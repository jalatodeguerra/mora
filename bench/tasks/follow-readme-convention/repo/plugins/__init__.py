from plugins import plugin_upper

REGISTRY = [plugin_upper]


def run(name, text):
    for plugin in REGISTRY:
        if plugin.NAME == name:
            return plugin.run(text)
    raise KeyError(name)
