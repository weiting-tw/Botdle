// Copies files between Supabase Storage and R2, a round at a time. private.files_move()
// starts it and calls again every minute until nothing is left. Nothing is deleted.
// A file counts as moved only when the copy, read back, has the same size and SHA-256;
// from then on it is read from the new place.
import { type R2, sha256 } from "./r2.ts";

const base = (mime: string | null) => (mime ?? "").split(";")[0].trim().toLowerCase();
type Bytes = { bytes: Uint8Array; mime: string | null };

export async function move(admin: any, files: R2 | null, rpc: (fn: string, args: Record<string, unknown>) => Promise<any>, key: string, to: unknown, seconds = 40) {
  const fromSupabase = async (bucket: string, path: string): Promise<Bytes | null> => {
    const { data, error } = await admin.storage.from(bucket).download(path);
    return error || !data ? null : { bytes: new Uint8Array(await data.arrayBuffer()), mime: data.type };
  };
  const end = Date.now() + seconds * 1000, done = { moved: 0, bytes: 0, problems: 0 };
  // One at a time: a file can be 50 MB, and a function has 256 MB. It has 2 s of CPU as well, hence the 60 MB.
  while (Date.now() < end && done.bytes < 60e6) {
    const f = await rpc("hub_file_move_next", { p_key: key, p_to: to });
    if (!f) break;
    try {
      if (!files) throw new Error("the R2 settings are missing");
      const [there, here] = to === "r2"
        ? [fromSupabase, (b: string, p: string) => files.read(b, p)]
        : [(b: string, p: string) => files.read(b, p), fromSupabase];
      const original = await there(f.bucket, f.path);
      if (!original) throw new Error("the original could not be read");
      if (original.bytes.length !== f.size) throw new Error(`the original has ${original.bytes.length} bytes, not ${f.size}`);
      const hash = await sha256(original.bytes);
      let copy = await here(f.bucket, f.path);
      if (!copy || copy.bytes.length !== f.size || base(copy.mime) !== base(f.mime) || await sha256(copy.bytes) !== hash) {
        if (to === "r2") await files.put(f.bucket, f.path, original.bytes, f.mime, f.name ?? f.path.split("/").pop().slice(37), true);
        else {
          if (copy) throw new Error("Supabase Storage has another file at this place");
          const { error } = await admin.storage.from(f.bucket).upload(f.path, original.bytes, { contentType: f.mime, upsert: false });
          if (error) throw new Error(`upload: ${error.message}`);
        }
        copy = await here(f.bucket, f.path);
      }
      if (!copy || copy.bytes.length !== f.size) throw new Error(`the copy has ${copy?.bytes.length ?? "no"} bytes, not ${f.size}`);
      if (base(copy.mime) !== base(f.mime)) throw new Error(`the copy has the type ${copy.mime}, not ${f.mime}`);
      if (await sha256(copy.bytes) !== hash) throw new Error("the copy has another hash");
      if (await rpc("hub_file_moved", { p_bucket: f.bucket, p_path: f.path, p_to: to, p_sha256: hash })) done.moved++;
      else if (to === "r2") await files.remove(f.bucket, [f.path]); // deleted meanwhile
      done.bytes += f.size;
    } catch (e) {
      done.problems++;
      await rpc("hub_file_problem", { p_bucket: f.bucket, p_path: f.path, p_problem: e instanceof Error ? e.message : String(e) });
    }
  }
  return done;
}
