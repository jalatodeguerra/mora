# Adding a plugin

1. Create `plugins/plugin_<name>.py` (the file name starts with `plugin_`).
2. The module defines `NAME` (a string, the plugin name) and `run(text)` which returns a string.
3. Register the module: import it in `plugins/__init__.py` and add it to the `REGISTRY` list there.
4. Add one line to CHANGELOG.md under "Unreleased", in the form `- plugin: <name>`.
