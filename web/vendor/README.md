# Third-party files

The page loads no code from other sites. What it needs from others is kept here,
byte-for-byte as published on npm, but for four fonts of PDF.js (below). The versions are fixed on purpose: nothing
changes until someone changes these files. `SHA256SUMS` lists every file and
`node web/tests/vendor.test.mjs` checks them.

`scripts/components.mjs` reads the two tables below. The public page `/licenses/`
and the list of components in `/licenses/sbom.json` are made from them, so a
folder, a license file or a built-in package that is not in a table stops the
publishing. One license is one [SPDX](https://spdx.org/licenses/) name.

| Package | Version | npm tarball | npm integrity | Files | License |
| --- | --- | --- | --- | --- | --- |
| hpke | 1.1.10 | https://registry.npmjs.org/hpke/-/hpke-1.1.10.tgz | `sha512-7jncBw+ZrgPtUt9CTe70sghBMggZQ1EwcIY32pwBuvRG7FMmBwmFzRUEfDEAOHnCVMafLKnW0D383USoTo5ukA==` | `index.js`, `LICENSE.md`, `README.md` | MIT |
| @supabase/supabase-js | 2.49.4 | https://registry.npmjs.org/@supabase/supabase-js/-/supabase-js-2.49.4.tgz | `sha512-jUF0uRUmS8BKt37t01qaZ88H9yV1mbGYnqLeuFWLcdV+x1P4fl0yP9DGtaEhFPZcwSom7u16GkLEH9QJZOqOkw==` | `dist/umd/supabase.js` (as `supabase.js`), `LICENSE`, `LICENSES-bundled.txt` (made by the script below) | MIT |
| pdfjs-dist | 5.4.530 | https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-5.4.530.tgz | `sha512-r1hWsSIGGmyYUAHR26zSXkxYWLXLMd6AwqcaFYG9YUZ0GBf5GvcjJSeo512tabM4GYFhxhl5pMCmPr7Q72Rq2Q==` | `LICENSE`, `legacy/build/pdf.min.mjs`, `legacy/build/pdf.worker.min.mjs`, `cmaps/`, `standard_fonts/`, `wasm/`, `iccs/` | Apache-2.0 |

`hpke` is Hybrid Public Key Encryption (RFC 9180) on top of the browser's own Web
Crypto. It has no dependencies. Only `web/e2e/e2e.js` uses it, to lock channel keys
to a member, and only an account that may use 🔒 channels loads that.

Those packages have the work of others in them, some of it built into a file:

| Component | Version | Inside | In these files | Where it comes from | Hash of that | License | License text | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| @supabase/auth-js | 2.69.1 | @supabase/supabase-js@2.49.4 | `supabase.js` | https://registry.npmjs.org/@supabase/auth-js/-/auth-js-2.69.1.tgz | `sha512-FILtt5WjCNzmReeRLq5wRs3iShwmnWgBvxHfqapC/VoljJl+W8hDAyFmf1NVw3zH+ZjZ05AKxiKxVeb0HNWRMQ==` | MIT | `LICENSES-bundled.txt` |  |
| @supabase/functions-js | 2.4.4 | @supabase/supabase-js@2.49.4 | `supabase.js` | https://registry.npmjs.org/@supabase/functions-js/-/functions-js-2.4.4.tgz | `sha512-WL2p6r4AXNGwop7iwvul2BvOtuJ1YQy8EbOd0dhG1oN1q8el/BIRSFCFnWAMM/vJJlHWLi4ad22sKbKr9mvjoA==` | MIT | `LICENSES-bundled.txt` |  |
| @supabase/node-fetch | 2.6.15 | @supabase/supabase-js@2.49.4 | `supabase.js` | https://registry.npmjs.org/@supabase/node-fetch/-/node-fetch-2.6.15.tgz | `sha512-1ibVeYUacxWYi9i0cf5efil6adJ9WRyZBLivgjs+AUpewx1F3xPi7gLgaASI2SmIQxPoCEjAsLAzKPgMJVgOUQ==` | MIT | `LICENSES-bundled.txt` | Only its browser entry. |
| @supabase/postgrest-js | 1.19.4 | @supabase/supabase-js@2.49.4 | `supabase.js` | https://registry.npmjs.org/@supabase/postgrest-js/-/postgrest-js-1.19.4.tgz | `sha512-O4soKqKtZIW3olqmbXXbKugUtByD2jPa8kL2m2c1oozAO11uCcGrRhkZL0kVxjBLrXHE0mdSkFsMj7jDSfyNpw==` | MIT | `LICENSES-bundled.txt` |  |
| @supabase/realtime-js | 2.11.2 | @supabase/supabase-js@2.49.4 | `supabase.js` | https://registry.npmjs.org/@supabase/realtime-js/-/realtime-js-2.11.2.tgz | `sha512-u/XeuL2Y0QEhXSoIPZZwR6wMXgB+RQbJzG9VErA3VghVt7uRfSVsjeqd7m5GhX3JR6dM/WRmLbVR8URpDWG4+w==` | MIT | `LICENSES-bundled.txt` |  |
| @supabase/storage-js | 2.7.1 | @supabase/supabase-js@2.49.4 | `supabase.js` | https://registry.npmjs.org/@supabase/storage-js/-/storage-js-2.7.1.tgz | `sha512-asYHcyDR1fKqrMpytAS1zjyEfvxuOIp1CIXX7ji4lHHcJKqyk+sLl/Vxgm4sN6u8zvuUtae9e4kDxQP2qrwWBA==` | MIT AND Apache-2.0 | `LICENSES-bundled.txt` | Its package.json says MIT, and the license file in the package is Apache-2.0. |
| core-js | 3.47.0 | pdfjs-dist@5.4.530 | `legacy/build/pdf.min.mjs`, `legacy/build/pdf.worker.min.mjs` | https://registry.npmjs.org/core-js/-/core-js-3.47.0.tgz | `sha512-c3Q2VVkGAUyupsjRnaNX6u8Dq2vAdzm9iuPj5FW0fRxzlxgq9Q39MDq10IvmQSpLgHQNyQzQmOo6bgGHmH3NNg==` | MIT | `licenses.json` | Only the parts that PDF.js needs in older browsers. |
| Foxit fonts | 5.4.530 | pdfjs-dist@5.4.530 | `standard_fonts/Foxit*.pfb` | https://github.com/mozilla/pdf.js/tree/v5.4.530/external/standard_fonts |  | BSD-3-Clause | `standard_fonts/LICENSE_FOXIT` | Taken from PDFium. All the font files say version 001.001, so this is the version of PDF.js. |
| Liberation fonts | 2.1.5 | pdfjs-dist@5.4.530 | `standard_fonts/Liberation*.ttf` | https://github.com/liberationfonts/liberation-fonts/files/7261482/liberation-fonts-ttf-2.1.5.tar.gz | `7191c669bf38899f73a2094ed00f7b800553364f90e2637010a69c0e268f25d0` | OFL-1.1 | `standard_fonts/LICENSE_LIBERATION` | Not the files PDF.js ships: those are version 1.07.4, which has another license. These are from the release of the Liberation fonts. |
| OpenJPEG | 2.5.4 | pdfjs-dist@5.4.530 | `wasm/openjpeg.wasm`, `wasm/openjpeg_nowasm_fallback.js` | https://github.com/uclouvain/openjpeg/tree/v2.5.4 |  | BSD-2-Clause | `wasm/LICENSE_OPENJPEG` | The version PDF.js names for this build. |
| pdf.js.openjpeg | 5.4.530 | pdfjs-dist@5.4.530 | `wasm/openjpeg.wasm`, `wasm/openjpeg_nowasm_fallback.js` | https://github.com/mozilla/pdf.js/tree/v5.4.530/external/openjpeg |  | BSD-2-Clause | `wasm/LICENSE_PDFJS_OPENJPEG` | Mozilla's build of OpenJPEG. It has no version of its own, so this is the version of PDF.js. |
| qcms | 0.3.0 | pdfjs-dist@5.4.530 | `wasm/qcms_bg.wasm` | https://static.crates.io/crates/qcms/qcms-0.3.0.crate | `edecfcd5d755a5e5d98e24cf43113e7cdaec5a070edd0f6b250c03a573da30fa` | MIT | `wasm/LICENSE_QCMS` |  |
| pdf.js.qcms | 5.4.530 | pdfjs-dist@5.4.530 | `wasm/qcms_bg.wasm` | https://github.com/mozilla/pdf.js/tree/v5.4.530/external/qcms |  | BSD-2-Clause | `wasm/LICENSE_PDFJS_QCMS` | Mozilla's build of qcms. It has no version of its own, so this is the version of PDF.js. The license is the one of the file PDF.js ships with it; the README of PDF.js and the repository mozilla/pdf.js.qcms say MIT. |
| once_cell | 1.21.3 | pdfjs-dist@5.4.530 | `wasm/qcms_bg.wasm` | https://static.crates.io/crates/once_cell/once_cell-1.21.3.crate | `42f5e15c9953c5e4ccceeb2e7382a716482c34515315f7b03532b8b4e8393d2d` | MIT OR Apache-2.0 | `licenses.json` |  |
| wasm-bindgen | 0.2.100 | pdfjs-dist@5.4.530 | `wasm/qcms_bg.wasm` | https://static.crates.io/crates/wasm-bindgen/wasm-bindgen-0.2.100.crate | `1edc8929d7499fc4e8f0be2262a241556cfc54a0bea223790e71446f2aab1ef5` | MIT OR Apache-2.0 | `licenses.json` |  |
| Adobe CMaps | 5.4.530 | pdfjs-dist@5.4.530 | `cmaps/*.bcmap` | https://github.com/mozilla/pdf.js/tree/v5.4.530/external/bcmaps |  | BSD-3-Clause | `cmaps/LICENSE` | Adobe's tables in the compact form of PDF.js. They have no version of their own, so this is the version of PDF.js. |
| CGATS001Compat-v2-micro | bdd8466 | pdfjs-dist@5.4.530 | `iccs/CGATS001Compat-v2-micro.icc` | https://github.com/saucecontrol/Compact-ICC-Profiles/blob/bdd84663061bc4ae95ca70decff54f581e27f702/profiles/CGATS001Compat-v2-micro.icc | `73e1ba37d2bad5bab2a964f40a9eed96209666efc067c3322626214bbef234a0` | CC0-1.0 | `iccs/LICENSE` | A color profile. The version is the commit it was taken from. |

The license text is a file of that package's folder here. `LICENSES-bundled.txt`
has the license files from the packages' own npm tarballs. `licenses.json` is
`scripts/components/licenses.json`: npm's files of PDF.js have no license text for
those, so `node scripts/components.mjs update` fetches it. Not in the table: the
small runtime pieces that the compilers (Rust, Emscripten, TypeScript, webpack) put
into what they make.

The four `LiberationSans-*.ttf` are not the ones of PDF.js. It ships version 1.07.4,
where the files name the older Liberation Fonts license (GPL version 2 with an
exception), next to the text of the SIL Open Font License. So they are replaced by
the files of the same name from the release 2.1.5 of the Liberation fonts, which
name the SIL Open Font License 1.1 themselves. `LICENSE_LIBERATION` is the same in
both. pdfjs-dist 6.5.438 still had 1.07.4.

`dist/umd/591.supabase.js` is left out on purpose: it is loaded only where there
is no native `WebSocket`, which no browser that runs this page lacks.

## Get the same files again and compare

Save as a script and run it with `bash` from the root of this repository. It
needs `npm`, `curl`, `tar` and `openssl`.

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

# the four fonts that are not the ones of PDF.js
curl -fsSL -o liberation.tar.gz https://github.com/liberationfonts/liberation-fonts/files/7261482/liberation-fonts-ttf-2.1.5.tar.gz
echo "7191c669bf38899f73a2094ed00f7b800553364f90e2637010a69c0e268f25d0  liberation.tar.gz" | shasum -a 256 -c -
mkdir liberation
tar -xzf liberation.tar.gz -C liberation --strip-components=1
cp liberation/LiberationSans-*.ttf $d/standard_fonts/
cp liberation/LICENSE $d/standard_fonts/LICENSE_LIBERATION

diff -r -x README.md -x SHA256SUMS out "$repo/web/vendor"
(cd out && find . -type f | sed 's|^\./||' | LC_ALL=C sort | tr '\n' '\0' | xargs -0 shasum -a 256) |
  diff - "$repo/web/vendor/SHA256SUMS"
echo "same as published"
```

## Update to another version

1. Put the new files in a new directory with the version in its name, so a
   browser never mixes old and new files, and delete the old directory. Change
   the versions in the script above and run it: the differences it shows should
   be only the ones you expect. For supabase-js, look again at which packages
   are built into `supabase.js`, and for PDF.js at the versions in the second
   table: core-js, qcms, once_cell and wasm-bindgen leave their version in the
   files (`scripts/components.mjs` compares it), and for OpenJPEG and the color profile look at
   `external/` in the repository of PDF.js at that version.
   The Liberation fonts stay the ones of their own release, unless PDF.js has
   newer ones by then: fonts say their version and license themselves, and
   `scripts/components.mjs` compares both with the table.
2. Point the page at it: the one import in `web/supabase.js` or `web/e2e/e2e.js`
   (then also the path in `tests/e2e/`), or the path in `web/pdf-view.html` (then update the script hash in its CSP;
   `web/tests/render.test.mjs` prints it).
3. Update both tables above and run `node scripts/components.mjs update`, which
   compares their hashes with npm and crates.io. Then write the sums again:

   ```sh
   cd web/vendor && find . -type f ! -path ./README.md ! -path ./SHA256SUMS |
     sed 's|^\./||' | LC_ALL=C sort | tr '\n' '\0' | xargs -0 shasum -a 256 > SHA256SUMS
   ```

4. Run `node web/tests/vendor.test.mjs` and `node web/tests/sbom.test.mjs`, and for hpke the tests in `tests/e2e/README.md`.
5. Try it in a real browser: sign in, send and receive a message, open a PDF
   with Chinese text.
