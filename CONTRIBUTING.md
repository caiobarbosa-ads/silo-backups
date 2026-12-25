# Contributing

Thanks for your interest. Issues and pull requests are welcome, in English, Portuguese or Spanish.

- **Bugs:** open an issue with the version, how you run Silo (Docker, Node, proxy) and the steps to reproduce. Security issues go through [SECURITY.md](SECURITY.md), not public issues.
- **Ideas:** open an issue first, so we can agree on the approach before you write code.

## Pull requests

- Silo has **no runtime dependencies** on purpose. Please keep it that way: Node's standard library is enough.
- Keep the change small and focused, and add a test for new behavior.
- Text shown in the panel goes through `t()` and needs the English and Spanish versions in `src/i18n.js`.
- Before opening the PR, run:

```bash
npm test
npm run e2e
```

GitHub Actions also runs the load test, three browsers, three HTTPS proxies and a real S3 server on every pull request.

By contributing, you agree that your work is released under the [MIT License](LICENSE).
