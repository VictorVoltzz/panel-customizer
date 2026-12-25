#!/usr/bin/python3
"""Janela de configuracoes avulsa do Panel Customizer.

Uso: python3 settings.py
Alternativa ao botao de configuracoes das Extensoes do Cinnamon:
edita o mesmo editor e grava em ~/.config/panel-customizer/config.json,
que a extensao monitora e aplica na hora.
"""

import json
import os
import sys
import types

import gi
gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
from gi.repository import Gtk  # noqa: E402

# O editor foi feito para o widget customizado das configuracoes do
# Cinnamon; fora dele, SettingsWidget e so um Gtk.Box.
stub = types.ModuleType("JsonSettingsWidgets")
stub.SettingsWidget = Gtk.Box
sys.modules.setdefault("JsonSettingsWidgets", stub)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import CustomWidgets  # noqa: E402

CONFIG_FILE = os.path.expanduser("~/.config/panel-customizer/config.json")


class FileSettings:
    # O set_value abaixo ja grava o arquivo-ponte que a extensao
    # monitora; o editor nao precisa gravar de novo por cima.
    writes_bridge_file = True

    def listen(self, key, callback):
        pass

    def set_value(self, key, value):
        os.makedirs(os.path.dirname(CONFIG_FILE), exist_ok=True)
        CustomWidgets.atomic_write(CONFIG_FILE, value)


def main():
    initial = "{}"
    if os.path.isfile(CONFIG_FILE):
        with open(CONFIG_FILE, encoding="utf-8") as f:
            initial = f.read()
    editor = CustomWidgets.PanelCustomizerEditor(
        {"value": initial}, "config-json", FileSettings())
    window = Gtk.Window(title="Panel Customizer")
    window.set_default_size(760, 560)
    window.connect("destroy", Gtk.main_quit)
    window.add(editor)
    window.show_all()
    Gtk.main()


if __name__ == "__main__":
    main()
