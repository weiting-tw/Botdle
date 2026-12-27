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
| @supabase/supabase-js | 2.121.0 | https://registry.npmjs.org/@supabase/supabase-js/-/supabase-js-2.121.0.tgz | `sha512-SvsOszZwEBWk3UFlt8uaRcrKjPVnL56rj3qTEVk7FpoB4neJfZac4cc9yKSpvSeYamtJUAL23nkedcfzjAZavQ==` | `dist/umd/supabase.js` (as `supabase.js`), `LICENSE`, `LICENSES-bundled.txt` (made by the script below) | MIT |
| pdfjs-dist | 5.4.530 | https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-5.4.530.tgz | `sha512-r1hWsSIGGmyYUAHR26zSXkxYWLXLMd6AwqcaFYG9YUZ0GBf5GvcjJSeo512tabM4GYFhxhl5pMCmPr7Q72Rq2Q==` | `LICENSE`, `legacy/build/pdf.min.mjs`, `legacy/build/pdf.worker.min.mjs`, `cmaps/`, `standard_fonts/`, `wasm/`, `iccs/` | Apache-2.0 |

`hpke` is Hybrid Public Key Encryption (RFC 9180) on top of the browser's own Web
Crypto. It has no dependencies. Only `web/e2e/e2e.js` uses it, to lock channel keys
to a member, and only an account that may use 🔒 channels loads that.

Those packages have the work of others in them, some of it built into a file:

| Component | Version | Inside | In these files | Where it comes from | Hash of that | License | License text | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| @supabase/auth-js | 2.121.0 | @supabase/supabase-js@2.121.0 | `supabase.js` | https://registry.npmjs.org/@supabase/auth-js/-/auth-js-2.121.0.tgz | `sha512-NFOwPDrGJ+ojtTh2MAph3XRalBpwgCIg39owOxJL/MJGp0MN1SKO//J8N0XVmyA1rzc+xnKBM/NwW8RXdXG8Cw==` | MIT | `LICENSES-bundled.txt` |  |
| @supabase/functions-js | 2.121.0 | @supabase/supabase-js@2.121.0 | `supabase.js` | https://registry.npmjs.org/@supabase/functions-js/-/functions-js-2.121.0.tgz | `sha512-IS8YaVHLm1CnWgkhc4qKPL5u1/MFTwpWoLviwEHci3vIBcu0k4pTAnTtHcoMEN+AziBdV+TKpAPxOrkU9ByZxA==` | MIT | `LICENSES-bundled.txt` |  |
| @supabase/phoenix | 0.4.5 | @supabase/supabase-js@2.121.0 | `supabase.js` | https://registry.npmjs.org/@supabase/phoenix/-/phoenix-0.4.5.tgz | `sha512-aAn9H9ovVyeApKy11OWOrrOGq8DV68yWeH4ud2lN9fzn4aO8Zb5GLL9m1pUg9nLqIcT+ZDfAcsZe0E/nqdv2lw==` | MIT | `LICENSES-bundled.txt` | Supabase's fork of the JavaScript client of Phoenix. realtime-js uses it. |
| @supabase/postgrest-js | 2.121.0 | @supabase/supabase-js@2.121.0 | `supabase.js` | https://registry.npmjs.org/@supabase/postgrest-js/-/postgrest-js-2.121.0.tgz | `sha512-g710VW5TFaohikX4W/+ZAdIJ8CmUVgcfgWWwPUSaOjHIylU4suQ47maYmVK4REVfVce4Js/jYAula/MEzqqX4g==` | MIT | `LICENSES-bundled.txt` |  |
| @supabase/realtime-js | 2.121.0 | @supabase/supabase-js@2.121.0 | `supabase.js` | https://registry.npmjs.org/@supabase/realtime-js/-/realtime-js-2.121.0.tgz | `sha512-gk1Aiil16xCysb78Ek7/jhHQgpHmjEFu0Hcjvox5r4AxP2OmceYIn4BxwiOre0MBjlpiu+A8ywFPSl4teFg58A==` | MIT | `LICENSES-bundled.txt` |  |
| @supabase/storage-js | 2.121.0 | @supabase/supabase-js@2.121.0 | `supabase.js` | https://registry.npmjs.org/@supabase/storage-js/-/storage-js-2.121.0.tgz | `sha512-tMkwdlhazVsPlvvtFUmI9Xqa0nxAgaICGd0EvufpygNPZdU9JIVN4TL9VA5ZmABmrpOS7G7LZ2Xe9b0egT0mnw==` | MIT | `LICENSES-bundled.txt` |  |
| iceberg-js | 0.8.1 | @supabase/supabase-js@2.121.0 | `supabase.js` | https://registry.npmjs.org/iceberg-js/-/iceberg-js-0.8.1.tgz | `sha512-1dhVQZXhcHje7798IVM+xoo/1ZdVfzOMIc8/rgVSijRK38EDqOJoGula9N/8ZI5RD8QTxNQtK/Gozpr+qUqRRA==` | MIT | `LICENSES-bundled.txt` | storage-js uses it. |
| tslib | 2.8.1 | @supabase/supabase-js@2.121.0 | `supabase.js` | https://registry.npmjs.org/tslib/-/tslib-2.8.1.tgz | `sha512-oJFu94HQb+KVduSUQL7wnpmqnfmLsOA/nAh6b6EH0wCEoK0/mPeXU6c3wKDV83MkOuHPRHtSXKKU99IBazS/2w==` | 0BSD | `LICENSES-bundled.txt` | Only `__rest` and `__awaiter`. auth-js and functions-js import them. |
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

`supabase.js` sets its global `supabase` only as a plain script: `import` leaves
nothing behind, because its first line is a `var`. So `web/index.html` and
`web/oauth/consent/index.html` load it with `<script defer>`, before the modules.

## Get the same files again and compare

Save as a script and run it with `bash` from the root of this repository. It
needs `npm`, `curl`, `tar` and `openssl`.

```sh
set -eu
repo=$PWD
cd "$(mktemp -d)"
for p in hpke@1.1.10 @supabase/supabase-js@2.121.0 pdfjs-dist@5.4.530 \
  @supabase/auth-js@2.121.0 @supabase/functions-js@2.121.0 @supabase/phoenix@0.4.5 \
  @supabase/postgrest-js@2.121.0 @supabase/realtime-js@2.121.0 @supabase/storage-js@2.121.0 \
  iceberg-js@0.8.1 tslib@2.8.1; do
  file=$(npm pack --silent "$p")
  sum="sha512-$(openssl dgst -sha512 -binary "$file" | openssl base64 -A)"
  [ "$sum" = "$(npm view "$p" dist.integrity)" ] || { echo "wrong integrity: $p"; exit 1; }
  name=${p%@*}
  mkdir -p "npm/${name#@supabase/}"
  tar -xzf "$file" -C "npm/${name#@supabase/}"
done

h=out/hpke-1.1.10
s=out/supabase-js-2.121.0
d=out/pdfjs-dist-5.4.530
mkdir -p $h $s $d/legacy/build
cp npm/hpke/package/index.js npm/hpke/package/LICENSE.md npm/hpke/package/README.md $h/
cp npm/supabase-js/package/dist/umd/supabase.js npm/supabase-js/package/LICENSE $s/
for p in @supabase/auth-js@2.121.0 @supabase/functions-js@2.121.0 @supabase/phoenix@0.4.5 @supabase/postgrest-js@2.121.0 \
  @supabase/realtime-js@2.121.0 @supabase/storage-js@2.121.0 iceberg-js@0.8.1 tslib@2.8.1; do
  printf '===== %s =====\n\n' "$p"
  name=${p%@*}
  cat npm/"${name#@supabase/}"/package/LICENSE*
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
2. Point the page at it: for supabase-js the paths in `web/index.html` (two) and
   `web/oauth/consent/index.html`, for hpke the one import in `web/e2e/e2e.js`
   (then also the path in `tests/e2e/`), or the path in `web/pdf-view.html` (then update the script hash in its CSP;
   `web/tests/render.test.mjs` prints it).
3. Update both tables above and run `node scripts/components.mjs update`, which
   compares their hashes with npm and crates.io. Then write the sums again:

   ```sh
   cd web/vendor && find . -type f ! -path ./README.md ! -path ./SHA256SUMS |
     sed 's|^\./||' | LC_ALL=C sort | tr '\n' '\0' | xargs -0 shasum -a 256 > SHA256SUMS
   ```

4. Run `node web/tests/vendor.test.mjs` and `node web/tests/sbom.test.mjs`, and for hpke the tests in `tests/e2e/README.md`.
   For supabase-js also `node web/tests/supabase-js.test.mjs` and `ONLY=update web/tests/flows.sh chromium`:
   who is signed in has to stay signed in.
5. Try it in a real browser: sign in, send and receive a message, open a PDF
   with Chinese text.
