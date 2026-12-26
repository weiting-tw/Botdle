// Copies files between Supabase Storage and R2, a round at a time. private.files_move()
// starts it and calls again every minute until nothing is left. On the way to R2 files are
// encrypted with the key in use; one under an older key is encrypted anew.
//
// A file counts as moved only when the copy was read back, decrypted, and has the size and
// SHA-256 of the original; from then on it is read from the new place. Nothing is deleted in
// Supabase Storage; in R2, only the copy that the new one replaces, once that is checked. On the way
// back a file whose original is still there needs neither R2 nor a key: its hash is on record.
import { createHash } from "node:crypto";
import { erase, get, NoFiles, put, ready, type Sealed } from "./files.ts";

type Bytes = AsyncIterable<Uint8Array>;
type File = {
  bucket: string; path: string; mime: string; size: number;
  claim: string; was: Sealed | null; into: Sealed | null; old: string | null; sha256: string | null;
};

export async function move(admin: any, rpc: (fn: string, args: Record<string, unknown>) => Promise<any>, key: string, to: unknown, seconds = 40) {
  if (to === "r2" && !ready()) throw new NoFiles("files_off: the R2 settings are missing");
  const inSupabase = async (f: File): Promise<Blob | null> => (await admin.storage.from(f.bucket).download(f.path)).data;
  const end = Date.now() + seconds * 1000, done = { moved: 0, bytes: 0, problems: 0 };
  // One at a time: a file can be 50 MB, and a function has 256 MB. It has 2 s of CPU as well, hence the 25 MB.
  while (Date.now() < end && done.bytes < 25e6) {
    // What the fields say is at hub_file_move_next. Until hub_file_move_end no other round gets a file.
    const f: File | null = await rpc("hub_file_move_next", { p_key: key, p_to: to });
    if (!f) break;
    const place = `${f.bucket}/${f.path}`;
    let problem: string | null = null;
    try {
      const original = f.was ? await get(f.was, place) : (await inSupabase(f))?.stream();
      if (!original) throw new Error("the original could not be read");
      const hash = createHash("sha256");
      let size = 0;
      const read = (async function* () {
        for await (const part of original as Bytes) {
          hash.update(part);
          size += part.length;
          yield part;
        }
      })();
      const wrong = () => new Error(`the original does not have ${f.size} bytes`);
      if (f.into) {
        if (await put(f.into, place, read, true) === "size") throw wrong();
      } else {
        const parts: Uint8Array[] = [];
        for await (const part of read) parts.push(part.slice());
        if (size !== f.size) throw wrong();
        if (!f.sha256 && !await inSupabase(f)) {
          const { error } = await admin.storage.from(f.bucket).upload(f.path, new Blob(parts as BlobPart[], { type: f.mime }), { contentType: f.mime, upsert: false });
          if (error) throw new Error(`upload: ${error.message}`);
        }
      }
      const sha256 = hash.digest("hex");
      if (f.sha256 && sha256 !== f.sha256) throw new Error("the original in Supabase Storage is not the file that was moved");
      if (!f.sha256) {
        const copy = f.into ? await get(f.into, place) : (await inSupabase(f))?.stream();
        if (!copy) throw new Error("the copy could not be read");
        const again = createHash("sha256");
        for await (const part of copy as Bytes) again.update(part);
        if (again.digest("hex") !== sha256) throw new Error("the copy is not the same as the original");
      }
      const now = await rpc("hub_file_moved", { p_bucket: f.bucket, p_path: f.path, p_claim: f.claim, p_to: to, p_sha256: sha256, p_object: f.into?.object ?? null });
      if (now === "moved") {
        done.moved++;
        if (f.old) await erase(f.old);
      } else if (now === "gone" && f.into) await erase(f.into.object); // deleted meanwhile: so is the copy
    } catch (e) {
      done.problems++;
      problem = e instanceof Error ? e.message : String(e);
    }
    await rpc("hub_file_move_end", { p_bucket: f.bucket, p_path: f.path, p_claim: f.claim, p_problem: problem });
    done.bytes += f.size;
  }
  return done;
}
