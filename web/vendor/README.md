# Third-party files

The page loads no code from other sites. What it needs from others is kept here,
byte-for-byte as published on npm. The versions are fixed on purpose: nothing
changes until someone changes these files. `SHA256SUMS` lists every file and
`node web/tests/vendor.test.mjs` checks them.

| Package | Version | npm tarball | npm integrity | Files | License |
| --- | --- | --- | --- | --- | --- |
| hpke | 1.1.10 | https://registry.npmjs.org/hpke/-/hpke-1.1.10.tgz | `sha512-7jncBw+ZrgPtUt9CTe70sghBMggZQ1EwcIY32pwBuvRG7FMmBwmFzRUEfDEAOHnCVMafLKnW0D383USoTo5ukA==` | `index.js`, `LICENSE.md`, `README.md` | MIT |
| @supabase/supabase-js | 2.49.4 | https://registry.npmjs.org/@supabase/supabase-js/-/supabase-js-2.49.4.tgz | `sha512-jUF0uRUmS8BKt37t01qaZ88H9yV1mbGYnqLeuFWLcdV+x1P4fl0yP9DGtaEhFPZcwSom7u16GkLEH9QJZOqOkw==` | `dist/umd/supabase.js` (as `supabase.js`), `LICENSE` | MIT |
| pdfjs-dist | 5.4.530 | https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-5.4.530.tgz | `sha512-r1hWsSIGGmyYUAHR26zSXkxYWLXLMd6AwqcaFYG9YUZ0GBf5GvcjJSeo512tabM4GYFhxhl5pMCmPr7Q72Rq2Q==` | `LICENSE`, `legacy/build/pdf.min.mjs`, `legacy/build/pdf.worker.min.mjs`, `cmaps/`, `standard_fonts/`, `wasm/`, `iccs/` | Apache-2.0; fonts, decoders and color profile have their own license files next to them |

`hpke` is Hybrid Public Key Encryption (RFC 9180) on top of the browser's own Web
Crypto. It has no dependencies. Only `web/e2e/e2e.js` uses it, to lock channel keys
to a member, and only an account that may use 🔒 channels loads that.

`supabase.js` has other packages built into it: auth-js 2.69.1, functions-js
2.4.4, node-fetch 2.6.15 (its browser entry), postgrest-js 1.19.4, realtime-js
2.11.2 and storage-js 2.7.1, all under `@supabase/`. Their license files, taken
from their own npm tarballs, are in `LICENSES-bundled.txt`. All are MIT, except
that the storage-js tarball says MIT in `package.json` and ships the Apache-2.0
text.

`dist/umd/591.supabase.js` is left out on purpose: it is loaded only where there
is no native `WebSocket`, which no browser that runs this page lacks.

## Get the same files from npm and compare

Save as a script and run it with `bash` from the root of this repository. It
needs `npm`, `tar` and `openssl`.

```sh
set -eu
repo=$PWD
cd "$(mktemp -d)"
for p in hpke@1.1.10 @supabase/supabase-js@2.49.4 pdfjs-dist@5.4.530 \
  @supabase/auth-js@2.69.1 @supabase/functions-js@2.4.4 @supabase/node-fetch@2.6.15 \
  @supabase/postgrest-js@1.19.4 @supabase/realtime-js@2.11.2 @supabase/storage-js@2.7.1; do
  file=$(npm pack --silent "$p")
  sum="sha512-$(openssl dgst -sha512 -binary "$file" | openssl base64 -A)"
  [ "$sum" = "$(npm view "$p" dist.integrity)" ] || { echo "wrong integrity: $p"; exit 1; }
  name=${p%@*}
  mkdir -p "npm/${name#@supabase/}"
  tar -xzf "$file" -C "npm/${name#@supabase/}"
done

h=out/hpke-1.1.10
s=out/supabase-js-2.49.4
d=out/pdfjs-dist-5.4.530
mkdir -p $h $s $d/legacy/build
cp npm/hpke/package/index.js npm/hpke/package/LICENSE.md npm/hpke/package/README.md $h/
cp npm/supabase-js/package/dist/umd/supabase.js npm/supabase-js/package/LICENSE $s/
for p in auth-js@2.69.1 functions-js@2.4.4 node-fetch@2.6.15 postgrest-js@1.19.4 realtime-js@2.11.2 storage-js@2.7.1; do
  printf '===== @supabase/%s =====\n\n' "$p"
  cat npm/"${p%@*}"/package/LICENSE*
  printf '\n'
done > $s/LICENSES-bundled.txt
from=npm/pdfjs-dist/package
cp $from/LICENSE $d/
cp $from/legacy/build/pdf.min.mjs $from/legacy/build/pdf.worker.min.mjs $d/legacy/build/
cp -R $from/cmaps $from/standard_fonts $from/wasm $from/iccs $d/

diff -r -x README.md -x SHA256SUMS out "$repo/web/vendor"
(cd out && find . -type f | sed 's|^\./||' | LC_ALL=C sort | tr '\n' '\0' | xargs -0 shasum -a 256) |
  diff - "$repo/web/vendor/SHA256SUMS"
echo "same as npm"
```

## Update to another version

1. Put the new files in a new directory with the version in its name, so a
   browser never mixes old and new files, and delete the old directory. Change
   the versions in the script above and run it: the differences it shows should
   be only the ones you expect. For supabase-js, look again at which packages
   are built into `supabase.js`.
2. Point the page at it: the one import in `web/supabase.js` or `web/e2e/e2e.js`
   (then also the path in `tests/e2e/`), or the path in `web/pdf-view.html` (then update the script hash in its CSP;
   `web/tests/render.test.mjs` prints it).
3. Update the table above, then write the sums again:

   ```sh
   cd web/vendor && find . -type f ! -path ./README.md ! -path ./SHA256SUMS |
     sed 's|^\./||' | LC_ALL=C sort | tr '\n' '\0' | xargs -0 shasum -a 256 > SHA256SUMS
   ```

4. Run `node web/tests/vendor.test.mjs`, and for hpke the tests in `tests/e2e/README.md`.
5. Try it in a real browser: sign in, send and receive a message, open a PDF
   with Chinese text.
