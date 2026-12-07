# Contributing

See [README.md](README.md#development-checks) for installation and local checks:

```sh
PYTHONPATH=src .venv/bin/python -m unittest discover -s tests -v
npm run check:ui && npm run test:ui
npm run test:browser
```
