# What `scripts/components.mjs` reads

- `npm.json`, `pypi.json`, `licenses.json`: written by
  `node scripts/components.mjs update` from npm, PyPI, crates.io and the
  `python3` it runs with. Run it after changing an `npm:` import in
  `supabase/functions/`, `connector/requirements-e2e.txt` or a table in
  `web/vendor/README.md`. Behind a proxy, set `NODE_USE_ENV_PROXY=1`.
  - `npm.json` has more than the imports: also what those packages need. Where they
    ask for a range (`^8.18.0`), nothing in this repository fixes the version. The
    file has the one npm gave on the day in `taken`; the functions use the one
    npm had when they were deployed. The note of the component says so.
- `schema/`: the official JSON schemas of CycloneDX 1.7, byte for byte from
  the tag [1.7.2](https://github.com/CycloneDX/specification/tree/1.7.2/schema).
  They are under the
  [Apache License 2.0](https://github.com/CycloneDX/specification/blob/1.7.2/LICENSE).
  `web/tests/sbom.test.mjs` checks their hashes and the generated file against them.

| Schema | SHA-256 |
| --- | --- |
| [bom-1.7.schema.json](https://raw.githubusercontent.com/CycloneDX/specification/1.7.2/schema/bom-1.7.schema.json) | `73308edec3ab2d38bfffd993e96a042b594314143b6971a6e9ed98bbb6bd76ce` |
| [cryptography-defs.schema.json](https://raw.githubusercontent.com/CycloneDX/specification/1.7.2/schema/cryptography-defs.schema.json) | `027b059a729a06d591bac79a584ef04f83fc32d91a826fdba6ad3c98a10e5b44` |
| [jsf-0.82.schema.json](https://raw.githubusercontent.com/CycloneDX/specification/1.7.2/schema/jsf-0.82.schema.json) | `8bae002c25e723db7ee1f26afde680ae1a2b1a8f6b4b4b0fd65dc3becb090aae` |
| [spdx.schema.json](https://raw.githubusercontent.com/CycloneDX/specification/1.7.2/schema/spdx.schema.json) | `4b345e2329f209f34e960ae2a8e7cb46a166907e6a45e94978565925dc47b359` |
