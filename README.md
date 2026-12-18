<p align="center">
  <a href="https://openparser.dev">
    <img src="./readme-logo.svg" alt="OpenParser" width="320" height="90" />
  </a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@openparser/cli"><img src="https://img.shields.io/npm/v/@openparser/cli?label=CLI&style=flat-square&color=5566e0" alt="CLI on npm" /></a>
  <a href="https://www.npmjs.com/package/@openparser/sdk"><img src="https://img.shields.io/npm/v/@openparser/sdk?label=TypeScript&style=flat-square&color=5566e0" alt="TypeScript SDK on npm" /></a>
  <a href="https://pypi.org/project/openparser-sdk/"><img src="https://img.shields.io/pypi/v/openparser-sdk?style=flat-square&color=5566e0" alt="Python SDK on PyPI" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-5566e0?style=flat-square&color=5566e0" alt="Apache 2.0 license" /></a>
  <a href="https://docs.openparser.dev"><img src="https://img.shields.io/badge/Docs-5566e0?style=flat-square&color=5566e0" alt="Documentation" /></a>
</p>

**OpenParser** turns PDFs and images into text, layouts, and structured data with one API.

## Get started

```bash
npm install -g @openparser/cli
openparser auth login
openparser parse sync ./document.pdf --json
```

Choose the [TypeScript SDK](packages/sdk-typescript),
[Python SDK](packages/sdk-python), or [CLI](packages/cli).

## Packages

| Package | Use for | Source |
| ------- | ------- | ------ |
| [`@openparser/schema`](https://www.npmjs.com/package/@openparser/schema) | Runtime validation and generated types | [`packages/schema`](packages/schema) |
| [`@openparser/lineage`](https://www.npmjs.com/package/@openparser/lineage) | Complete data derivation DAGs | [`packages/lineage`](packages/lineage) |
| [`@openparser/adapters`](https://www.npmjs.com/package/@openparser/adapters) | Provider response conversion | [`packages/adapters`](packages/adapters) |
| [`@openparser/cli`](https://www.npmjs.com/package/@openparser/cli) | Terminals, CI jobs, and agent tools | [`packages/cli`](packages/cli) |
| [`@openparser/sdk`](https://www.npmjs.com/package/@openparser/sdk) | TypeScript applications | [`packages/sdk-typescript`](packages/sdk-typescript) |
| [`openparser-sdk`](https://pypi.org/project/openparser-sdk/) | Python applications (import `openparser`) | [`packages/sdk-python`](packages/sdk-python) |

## Development

Install the dependencies and run the checks from the repository root:

```bash
bun install
bun run typecheck
bun test
```

Python SDK work uses `uv` inside `packages/sdk-python`.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## License

[Apache-2.0](LICENSE)
