# hpke 1.1.10

Hybrid Public Key Encryption (RFC 9180) on top of the browser's own Web Crypto, by
Filip Skokan, MIT license (`LICENSE.md`). `web/e2e/e2e.js` uses it to lock channel keys
to a member. It has no dependencies.

`index.js` and `LICENSE.md` are from the npm package
[`hpke`](https://www.npmjs.com/package/hpke/v/1.1.10), unchanged. Source:
<https://github.com/panva/hpke/tree/v1.1.10>. Don't edit it here.

| | |
|---|---|
| npm integrity of the package | `sha512-7jncBw+ZrgPtUt9CTe70sghBMggZQ1EwcIY32pwBuvRG7FMmBwmFzRUEfDEAOHnCVMafLKnW0D383USoTo5ukA==` |
| SHA-256 of `index.js` | `f8a5759aa5bb3bda486a61ba56af904581f908d12b60b5018a936fdda9c46e6d` |

## Verify

In an empty folder:

```sh
npm pack hpke@1.1.10
openssl dgst -sha512 -binary hpke-1.1.10.tgz | openssl base64 -A   # the integrity above, without sha512-
tar -xzf hpke-1.1.10.tgz
shasum -a 256 package/index.js                                      # the SHA-256 above
cmp package/index.js <repo>/web/vendor/hpke-1.1.10/index.js          # says nothing when they are the same
```

## Update

1. Read the release notes and the difference between the two versions.
2. Verify the new package as above, against `npm view hpke@<version> dist.integrity`.
3. Put it in a new folder with the version in its name, change the import in
   `web/e2e/e2e.js`, and remove the old folder. The name keeps a browser from using an old copy.
4. Update the version and both hashes here, and run the tests in `tests/e2e`.
