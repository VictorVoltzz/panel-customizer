#!/usr/bin/python3
"""Editor de configuracoes do Panel Customizer (widget customizado
das configuracoes do Cinnamon). Edita um JSON guardado na chave
"config-json"; o botao Aplicar grava e a extensao aplica na hora.
"Salvar no tema atual" copia as imagens e grava o esquema em
<tema>/cinnamon/panel-customizer.json.
"""

import copy
import json
import locale
import os
import shutil

from JsonSettingsWidgets import SettingsWidget
from gi.repository import Gdk, GdkPixbuf, Gio, GLib, Gtk

POSITIONS = ["top", "bottom", "left", "right"]
HERE = os.path.dirname(os.path.abspath(__file__))


def load_strings():
    strings = {}
    try:
        with open(os.path.join(HERE, "locales", "en.json"), encoding="utf-8") as f:
            strings = json.load(f)
    except Exception:
        pass
    lang = ""
    for var in ("LANGUAGE", "LC_ALL", "LC_MESSAGES", "LANG"):
        if os.environ.get(var):
            lang = os.environ[var].split(":")[0]
            break
    if not lang:
        try:
            lang = locale.getlocale()[0] or ""
        except Exception:
            lang = ""
    lang = lang.split(".")[0].split("@")[0]
    for candidate in (lang, lang.split("_")[0]):
        if not candidate or candidate == "en":
            continue
        path = os.path.join(HERE, "locales", candidate + ".json")
        if os.path.isfile(path):
            try:
                with open(path, encoding="utf-8") as f:
                    strings.update(json.load(f))
            except Exception:
                pass
            break
    return strings


S = load_strings()


def _(key):
    return S.get(key, key)


def default_panel(enabled=False):
    return {
        "enabled": enabled,
        "copyFrom": "",
        "floating": False,
        "floatingOnlyNoMaximized": True,
        "gap": 8,
        "frameScale": 1.0,
        "dynamicLength": False,
        "piecesStyle": "normal",
        "cornerRadius": 0,
        "opacity": 100,
        "blurEnabled": False,
        "blurRadius": 12,
        "segments": [
            {"image": "", "repeat": False, "borderInner": "", "borderOuter": "",
             "borderInnerRepeat": True, "borderOuterRepeat": True},
            {"image": "", "repeat": True, "borderInner": "", "borderOuter": "",
             "borderInnerRepeat": True, "borderOuterRepeat": True},
            {"image": "", "repeat": False, "borderInner": "", "borderOuter": "",
             "borderInnerRepeat": True, "borderOuterRepeat": True},
        ],
    }


def default_config():
    cfg = {"version": 1, "useTheme": True, "panels": {}, "enabledPanels": {}}
    for pos in POSITIONS:
        cfg["panels"][pos] = default_panel(enabled=(pos == "bottom"))
    return cfg


def normalize(raw):
    cfg = default_config()
    if not isinstance(raw, dict):
        return cfg
    if isinstance(raw.get("useTheme"), bool):
        cfg["useTheme"] = raw["useTheme"]
    if isinstance(raw.get("enabledPanels"), dict):
        for pos in POSITIONS:
            if isinstance(raw["enabledPanels"].get(pos), bool):
                cfg["enabledPanels"][pos] = raw["enabledPanels"][pos]
    panels = raw.get("panels") or {}
    for pos in POSITIONS:
        p = panels.get(pos)
        if not isinstance(p, dict):
            continue
        d = cfg["panels"][pos]
        for key in ("enabled", "floating", "floatingOnlyNoMaximized",
                    "dynamicLength", "blurEnabled"):
            if isinstance(p.get(key), bool):
                d[key] = p[key]
        if isinstance(p.get("copyFrom"), str):
            d["copyFrom"] = p["copyFrom"]
        if isinstance(p.get("gap"), (int, float)):
            d["gap"] = max(0, min(64, int(p["gap"])))
        if isinstance(p.get("frameScale"), (int, float)):
            d["frameScale"] = max(0.5, min(1.0, float(p["frameScale"])))
        if p.get("piecesStyle") in ("normal", "two", "three"):
            d["piecesStyle"] = p["piecesStyle"]
        if isinstance(p.get("cornerRadius"), (int, float)):
            d["cornerRadius"] = max(0, min(64, int(p["cornerRadius"])))
        if isinstance(p.get("opacity"), (int, float)):
            d["opacity"] = max(10, min(100, int(p["opacity"])))
        if isinstance(p.get("blurRadius"), (int, float)):
            d["blurRadius"] = max(1, min(60, int(p["blurRadius"])))
        segs = p.get("segments")
        if isinstance(segs, list) and segs:
            d["segments"] = [
                {
                    "image": (s or {}).get("image", "") or "",
                    "repeat": bool((s or {}).get("repeat")),
                    "borderInner": (s or {}).get("borderInner", "") or "",
                    "borderOuter": (s or {}).get("borderOuter", "") or "",
                    "borderInnerRepeat": (s or {}).get("borderInnerRepeat", True) is not False,
                    "borderOuterRepeat": (s or {}).get("borderOuterRepeat", True) is not False,
                }
                for s in segs
            ]
    return cfg


def panel_has_customization(panel):
    """True se o painel tem algo alem do padrao -- imagem ou qualquer
    ajuste novo (flutuante, dinamico, pecas, cantos, opacidade, blur,
    molduras, copiar de outro). Usado ao salvar no tema e ao abrir o
    editor: personalizacao sem imagem nao pode sumir."""
    if any(seg["image"] or seg["borderInner"] or seg["borderOuter"]
           for seg in panel["segments"]):
        return True
    return bool(
        panel.get("copyFrom") or panel.get("floating")
        or panel.get("dynamicLength") or panel.get("blurEnabled")
        or panel.get("piecesStyle") not in (None, "normal")
        or (panel.get("cornerRadius") or 0) > 0
        or (panel.get("opacity") or 100) < 100
        or abs((panel.get("frameScale") or 1.0) - 1.0) > 0.001)


def current_theme_name():
    try:
        return Gio.Settings.new("org.cinnamon.theme").get_string("name")
    except Exception:
        return ""


def atomic_write(path, text):
    """Grava via arquivo temporario + rename: nunca deixa arquivo
    vazio ou pela metade se algo cair no meio da escrita."""
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(text)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def load_theme_scheme():
    """Esquema panel-customizer.json do tema atual, se existir.

    Retorna (config normalizada com caminhos absolutos, pasta
    cinnamon do tema) ou None.
    """
    name = current_theme_name()
    if not name:
        return None
    for base in (os.path.expanduser("~/.themes"),
                 os.path.expanduser("~/.local/share/themes"),
                 "/usr/share/themes"):
        cinnamon_dir = os.path.join(base, name, "cinnamon")
        path = os.path.join(cinnamon_dir, "panel-customizer.json")
        if not os.path.isfile(path):
            continue
        try:
            with open(path, encoding="utf-8") as f:
                cfg = normalize(json.load(f))
        except Exception:
            return None
        for pos in POSITIONS:
            for seg in cfg["panels"][pos]["segments"]:
                for field in ("image", "borderInner", "borderOuter"):
                    value = seg[field]
                    if value and not os.path.isabs(os.path.expanduser(value)):
                        seg[field] = os.path.join(cinnamon_dir, value)
        return cfg, cinnamon_dir
    return None


def user_theme_dir(name):
    for base in (os.path.expanduser("~/.themes"),
                 os.path.expanduser("~/.local/share/themes")):
        path = os.path.join(base, name)
        if os.path.isdir(path):
            return path
    return None


class SegmentBox(Gtk.Box):
    """Um quadrante: borda interna, imagem, borda externa, Repetir."""

    def __init__(self, editor, pos, index):
        super().__init__(orientation=Gtk.Orientation.VERTICAL, spacing=2)
        self.editor = editor
        self.pos = pos
        self.index = index
        seg = editor.config["panels"][pos]["segments"][index]

        self.inner_btn = self._image_button(seg["borderInner"], "borderInner",
                                            _("border_inner"), small=True)
        self.pack_start(self.inner_btn, False, False, 0)
        self.pack_start(self._repeat_check("borderInnerRepeat"), False, False, 0)
        self.main_btn = self._image_button(seg["image"], "image",
                                           _("segment"), small=False)
        self.pack_start(self.main_btn, False, False, 0)
        repeat = Gtk.CheckButton(label=_("repeat"))
        repeat.set_active(bool(seg["repeat"]))
        repeat.connect("toggled", self._on_repeat)
        self.pack_start(repeat, False, False, 0)
        self.outer_btn = self._image_button(seg["borderOuter"], "borderOuter",
                                            _("border_outer"), small=True)
        self.pack_start(self.outer_btn, False, False, 0)
        self.pack_start(self._repeat_check("borderOuterRepeat"), False, False, 0)

    def _segment(self):
        return self.editor.config["panels"][self.pos]["segments"][self.index]

    def _image_button(self, path, field, tooltip, small):
        btn = Gtk.Button()
        btn.set_tooltip_text("%s — %s" % (tooltip, path or _("choose_image")))
        btn.set_size_request(72, 22 if small else 48)
        self._set_preview(btn, path, small)
        btn.connect("clicked", self._on_choose, field)
        btn.connect("button-press-event", self._on_button_press, field)
        btn.drag_dest_set(Gtk.DestDefaults.ALL,
                          [Gtk.TargetEntry.new("text/uri-list", 0, 0)],
                          Gdk.DragAction.COPY)
        btn.connect("drag-data-received", self._on_drop, field)
        return btn

    def _set_preview(self, btn, path, small):
        for child in btn.get_children():
            btn.remove(child)
        shown = False
        if path and os.path.isfile(os.path.expanduser(path)):
            try:
                pb = GdkPixbuf.Pixbuf.new_from_file_at_scale(
                    os.path.expanduser(path), 68, 20 if small else 44, True)
                btn.add(Gtk.Image.new_from_pixbuf(pb))
                shown = True
            except Exception:
                shown = False
        if not shown:
            label = Gtk.Label(label="+" if not path else os.path.basename(path))
            label.set_ellipsize(3)  # PANGO_ELLIPSIZE_END
            btn.add(label)
        btn.show_all()

    def _repeat_check(self, field):
        check = Gtk.CheckButton(label=_("repeat"))
        check.set_active(bool(self._segment().get(field, True)))
        check.connect("toggled",
                      lambda c: self._segment().__setitem__(field, c.get_active()))
        return check

    def _on_repeat(self, check):
        self._segment()["repeat"] = check.get_active()

    def _on_button_press(self, btn, event, field):
        if event.button == 2:  # botao do meio: limpa a imagem
            self._segment()[field] = ""
            self.editor.rebuild_panel_page(self.pos)
            return True
        if event.button == 3:  # botao direito
            if field == "image":
                self.editor.remove_segment(self.pos, self.index)
            else:
                self._segment()[field] = ""
                self.editor.rebuild_panel_page(self.pos)
            return True
        return False

    def _on_drop(self, btn, context, x, y, data, info, time, field):
        uris = data.get_uris()
        if uris:
            path = Gio.File.new_for_uri(uris[0]).get_path()
            if path:
                self._segment()[field] = path
                self.editor.rebuild_panel_page(self.pos)
        Gtk.drag_finish(context, True, False, time)

    def _on_choose(self, btn, field):
        # FileChooserNative (nao Dialog): com GTK_USE_PORTAL=1 ele delega
        # pro xdg-desktop-portal (ex.: File Chooser Plus); sem portal,
        # o GTK cai pro dialogo interno dele mesmo.
        parent = btn.get_toplevel()
        if not isinstance(parent, Gtk.Window):
            parent = None
        dialog = Gtk.FileChooserNative.new(
            _("choose_image"), parent, Gtk.FileChooserAction.OPEN, None, None)
        dialog.set_modal(True)
        filt = Gtk.FileFilter()
        filt.set_name(_("image_files"))
        for pattern in ("*.png", "*.svg", "*.webp", "*.jpg", "*.jpeg", "*.gif",
                        "*.PNG", "*.SVG", "*.WEBP", "*.JPG", "*.JPEG", "*.GIF"):
            filt.add_pattern(pattern)
        dialog.add_filter(filt)
        all_filt = Gtk.FileFilter()
        all_filt.set_name(_("all_files"))
        all_filt.add_pattern("*")
        dialog.add_filter(all_filt)
        current = self._segment()[field]
        if current and os.path.isdir(os.path.dirname(os.path.expanduser(current))):
            dialog.set_current_folder(os.path.dirname(os.path.expanduser(current)))
        if dialog.run() == Gtk.ResponseType.ACCEPT:
            self._segment()[field] = dialog.get_filename()
            self.editor.rebuild_panel_page(self.pos)
        dialog.destroy()


class PanelCustomizerEditor(SettingsWidget):
    def __init__(self, info, key, settings):
        SettingsWidget.__init__(self)
        self.key = key
        self.settings = settings
        try:
            self.user_config = normalize(json.loads(info.get("value") or "{}"))
        except Exception:
            self.user_config = default_config()
        # Config do usuario e config efetiva (a que o editor mostra)
        # sao coisas separadas: se o tema atual tem esquema, o editor
        # abre com as pecas dele nos lugares certos -- assim
        # aplicar/salvar mexendo num painel nao apaga a
        # personalizacao dos outros -- mas o esquema do tema nunca e
        # gravado dentro da config do usuario. Desmarcar "usar tema"
        # (ou trocar para um tema sem esquema) volta as pecas do
        # usuario, nao as do tema anterior.
        self.config = copy.deepcopy(self.user_config)
        self.scheme_config = None
        self._last_written = None
        if self.config["useTheme"]:
            self._merge_theme_scheme()
        # Ligar/desligar painel e escolha do usuario, fora do tema.
        self.enabled_panels = {}
        for pos in POSITIONS:
            if pos in self.config.get("enabledPanels", {}):
                self.enabled_panels[pos] = self.config["enabledPanels"][pos]
            else:
                self.enabled_panels[pos] = bool(
                    self.config["panels"][pos]["enabled"])
        self.panel_pages = {}

        self.set_orientation(Gtk.Orientation.VERTICAL)
        self.set_spacing(8)

        use_theme = Gtk.CheckButton(label=_("use_theme"))
        use_theme.set_active(bool(self.config["useTheme"]))
        use_theme.set_tooltip_text(_("use_theme_tip"))
        use_theme.connect("toggled", self._on_use_theme)
        self.pack_start(use_theme, False, False, 0)

        # Sem altura minima o notebook nasce prensado na janela de
        # configuracoes do Cinnamon e corta os segmentos.
        self.set_vexpand(True)
        notebook = Gtk.Notebook()
        notebook.set_vexpand(True)
        notebook.set_size_request(-1, 440)
        panels_page = Gtk.Notebook()
        panels_page.set_tab_pos(Gtk.PositionType.LEFT)
        for pos in ("bottom", "top", "left", "right"):
            page = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
            page.set_border_width(6)
            self.panel_pages[pos] = page
            self._fill_panel_page(pos)
            scroll = Gtk.ScrolledWindow()
            scroll.set_policy(Gtk.PolicyType.AUTOMATIC, Gtk.PolicyType.AUTOMATIC)
            scroll.add(page)
            panels_page.append_page(scroll, Gtk.Label(label=_("panel_" + pos)))
        notebook.append_page(panels_page, Gtk.Label(label=_("panels_tab")))
        notebook.set_show_tabs(False)
        self.pack_start(notebook, True, True, 0)

        buttons = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        apply_btn = Gtk.Button(label=_("apply"))
        apply_btn.connect("clicked", self._on_apply)
        buttons.pack_end(apply_btn, False, False, 0)
        save_btn = Gtk.Button(label=_("save_theme"))
        save_btn.connect("clicked", self._on_save_theme)
        buttons.pack_end(save_btn, False, False, 0)
        self.status = Gtk.Label(label="")
        self.status.set_halign(Gtk.Align.START)
        buttons.pack_start(self.status, True, True, 0)
        self.pack_start(buttons, False, False, 0)

        settings.listen(key, self._on_key_changed)

    # ---------- estado ----------
    def _on_enabled_toggled(self, check, pos):
        # Dinamico: aplica na hora, sem esperar o botao Aplicar e sem
        # gravar a escolha dentro do esquema do tema.
        self.enabled_panels[pos] = check.get_active()
        self._on_apply(None)

    def _merge_theme_scheme(self):
        """Sobrepoe o esquema do tema atual na config efetiva.
        Retorna True se havia esquema."""
        scheme = load_theme_scheme()
        if not scheme:
            self.scheme_config = None
            return False
        scheme_cfg, _cinnamon_dir = scheme
        self.scheme_config = copy.deepcopy(scheme_cfg)
        for pos in POSITIONS:
            panel = scheme_cfg["panels"][pos]
            if panel["enabled"] or panel_has_customization(panel):
                self.config["panels"][pos] = copy.deepcopy(panel)
        return True

    def _stash_user_edits(self):
        """Guarda na config do usuario so os paineis que o usuario
        de fato editou em relacao ao esquema do tema. Painel igual
        ao esquema nao e "assado" na config do usuario."""
        if not self.scheme_config:
            self.user_config["panels"] = copy.deepcopy(self.config["panels"])
            return
        for pos in POSITIONS:
            if self.config["panels"][pos] != self.scheme_config["panels"][pos]:
                self.user_config["panels"][pos] = copy.deepcopy(
                    self.config["panels"][pos])

    def _on_use_theme(self, check):
        use_theme = check.get_active()
        if use_theme == self.config["useTheme"]:
            return
        if use_theme:
            # Editando a config do usuario: guarda e mostra o tema.
            self.user_config["panels"] = copy.deepcopy(self.config["panels"])
            self.config["useTheme"] = True
            self._merge_theme_scheme()
        else:
            # Saindo do tema: guarda so o que foi editado e volta
            # para as pecas/configuracoes do usuario.
            self._stash_user_edits()
            self.config["useTheme"] = False
            self.config["panels"] = copy.deepcopy(self.user_config["panels"])
            self.scheme_config = None
        for pos in POSITIONS:
            self.rebuild_panel_page(pos)

    def _on_key_changed(self, key, value):
        if value == self._last_written:
            return  # eco do nosso proprio Aplicar
        try:
            incoming = normalize(json.loads(value or "{}"))
        except Exception:
            return
        if incoming != self.user_config:
            self.user_config = incoming
            self.config = copy.deepcopy(incoming)
            self.scheme_config = None
            if self.config["useTheme"]:
                self._merge_theme_scheme()
            for pos in POSITIONS:
                if pos in incoming.get("enabledPanels", {}):
                    self.enabled_panels[pos] = incoming["enabledPanels"][pos]
                self.rebuild_panel_page(pos)

    def _on_apply(self, _btn):
        # O que se grava e sempre a config do USUARIO (mesmo formato
        # de sempre, compativel com config.json existente): com
        # "usar tema" ligado, paineis iguais ao esquema nao entram
        # nela -- so edicoes reais do usuario.
        if self.config["useTheme"] and self.scheme_config:
            self._stash_user_edits()
        else:
            self.user_config["panels"] = copy.deepcopy(self.config["panels"])
        self.user_config["useTheme"] = bool(self.config["useTheme"])
        self.user_config["enabledPanels"] = dict(self.enabled_panels)
        text = json.dumps(self.user_config)
        self._last_written = text
        self.settings.set_value(self.key, text)
        # Ponte para a extensao (e para o settings.py avulso): a
        # extensao monitora este arquivo e recarrega ao mudar. No
        # settings.py avulso o proprio set_value ja grava esse
        # arquivo (writes_bridge_file), entao nao grava duas vezes.
        if not getattr(self.settings, "writes_bridge_file", False):
            try:
                config_dir = os.path.expanduser("~/.config/panel-customizer")
                os.makedirs(config_dir, exist_ok=True)
                atomic_write(os.path.join(config_dir, "config.json"), text)
            except Exception:
                pass
        self.status.set_text(_("applied"))

    def _on_save_theme(self, _btn):
        name = current_theme_name()
        theme_dir = user_theme_dir(name) if name else None
        if not theme_dir:
            self.status.set_text(_("save_theme_failed") % (name or "?"))
            return
        try:
            cinnamon_dir = os.path.join(theme_dir, "cinnamon")
            assets_dir = os.path.join(cinnamon_dir, "panel-customizer-assets")
            os.makedirs(assets_dir, exist_ok=True)
            cfg = copy.deepcopy(self.config)
            cfg.pop("enabledPanels", None)
            for pos in POSITIONS:
                panel = cfg["panels"][pos]
                panel["enabled"] = panel_has_customization(panel)
            for pos in POSITIONS:
                for index, seg in enumerate(cfg["panels"][pos]["segments"]):
                    for field in ("image", "borderInner", "borderOuter"):
                        path = seg[field]
                        if not path:
                            continue
                        src = os.path.expanduser(path)
                        if not os.path.isabs(src):
                            continue  # ja relativo ao tema
                        if not os.path.isfile(src):
                            continue
                        dest_name = "%s-%d-%s-%s" % (
                            pos, index, field, os.path.basename(src))
                        dest = os.path.join(assets_dir, dest_name)
                        if os.path.abspath(src) != os.path.abspath(dest):
                            # Temporario + rename: crash no meio da
                            # copia nao deixa asset truncado no tema.
                            tmp = dest + ".tmp"
                            shutil.copy2(src, tmp)
                            os.replace(tmp, dest)
                        seg[field] = os.path.join("panel-customizer-assets", dest_name)
            target = os.path.join(cinnamon_dir, "panel-customizer.json")
            atomic_write(target, json.dumps(cfg, ensure_ascii=False, indent=1))
            # O esquema salvo e exatamente o que o editor mostra:
            # atualiza a referencia para o Aplicar logo abaixo nao
            # "assar" essas pecas na config do usuario.
            self.scheme_config = copy.deepcopy(self.config)
            # Refresh imediato: aplicar tambem grava a ponte que a
            # extensao monitora, e ela recarrega o esquema do tema.
            self._on_apply(None)
            self.status.set_text(_("saved_theme") % target)
        except Exception as e:
            self.status.set_text(_("save_theme_failed") % str(e))

    # ---------- paginas de painel ----------
    def rebuild_panel_page(self, pos):
        page = self.panel_pages.get(pos)
        if page is None:
            return
        for child in page.get_children():
            page.remove(child)
        self._fill_panel_page(pos)
        page.show_all()

    def remove_segment(self, pos, index):
        segments = self.config["panels"][pos]["segments"]
        if len(segments) <= 1:
            segments[0] = {"image": "", "repeat": True,
                           "borderInner": "", "borderOuter": "",
                           "borderInnerRepeat": True,
                           "borderOuterRepeat": True}
        else:
            del segments[index]
        self.rebuild_panel_page(pos)

    def _fill_panel_page(self, pos):
        page = self.panel_pages[pos]
        cfg = self.config["panels"][pos]

        enabled = Gtk.CheckButton(label=_("enabled"))
        enabled.set_active(bool(self.enabled_panels[pos]))
        enabled.connect("toggled", self._on_enabled_toggled, pos)
        page.pack_start(enabled, False, False, 0)

        copy_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        copy_row.pack_start(Gtk.Label(label=_("copy_from")), False, False, 0)
        combo = Gtk.ComboBoxText()
        combo.append("", _("copy_none"))
        for other in POSITIONS:
            if other != pos:
                combo.append(other, _("panel_" + other))
        combo.set_active_id(cfg["copyFrom"] or "")
        combo.connect("changed", self._on_copy_changed, pos)
        copy_row.pack_start(combo, False, False, 0)
        page.pack_start(copy_row, False, False, 0)

        if cfg["copyFrom"]:
            return  # copiando: o resto vem do outro painel

        hint = Gtk.Label(label=_("segments_hint"))
        hint.set_line_wrap(True)
        hint.set_max_width_chars(72)
        hint.set_halign(Gtk.Align.START)
        page.pack_start(hint, False, False, 0)

        row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        add_left = Gtk.Button(label="+")
        add_left.set_valign(Gtk.Align.CENTER)
        add_left.connect("clicked", self._on_add_segment, pos, 1)
        row.pack_start(add_left, False, False, 0)
        for index in range(len(cfg["segments"])):
            row.pack_start(SegmentBox(self, pos, index), False, False, 0)
        add_right = Gtk.Button(label="+")
        add_right.set_valign(Gtk.Align.CENTER)
        add_right.connect("clicked", self._on_add_segment, pos,
                          max(1, len(cfg["segments"]) - 1))
        row.pack_start(add_right, False, False, 0)
        scroll = Gtk.ScrolledWindow()
        scroll.set_policy(Gtk.PolicyType.AUTOMATIC, Gtk.PolicyType.NEVER)
        scroll.add(row)
        page.pack_start(scroll, False, False, 0)

        floating = Gtk.CheckButton(label=_("floating"))
        floating.set_active(bool(cfg["floating"]))
        floating.connect("toggled", self._on_floating, pos)
        page.pack_start(floating, False, False, 0)

        if cfg["floating"]:
            only = Gtk.CheckButton(label=_("floating_only_no_max"))
            only.set_active(bool(cfg["floatingOnlyNoMaximized"]))
            only.set_margin_start(18)
            only.connect("toggled", lambda c: cfg.__setitem__(
                "floatingOnlyNoMaximized", c.get_active()))
            page.pack_start(only, False, False, 0)

            gap_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
            gap_row.set_margin_start(18)
            gap_row.pack_start(Gtk.Label(label=_("gap")), False, False, 0)
            gap = Gtk.SpinButton.new_with_range(0, 64, 1)
            gap.set_value(cfg["gap"])
            gap.connect("value-changed",
                        lambda s: cfg.__setitem__("gap", int(s.get_value())))
            gap_row.pack_start(gap, False, False, 0)
            page.pack_start(gap_row, False, False, 0)

        frame_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        frame_row.pack_start(Gtk.Label(label=_("frame_scale")), False, False, 0)
        frame_row.pack_start(Gtk.Label(label=_("frame_smaller")), False, False, 0)
        # Acima de 1.0 a moldura so sobrepoe os vizinhos: ela nao
        # consegue saltar para fora da caixa do painel.
        scale = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, 0.5, 1.0, 0.05)
        scale.set_value(cfg["frameScale"])
        scale.add_mark(1.0, Gtk.PositionType.BOTTOM, None)
        scale.set_draw_value(True)
        scale.set_digits(2)
        scale.connect("value-changed",
                      lambda s: cfg.__setitem__("frameScale", round(s.get_value(), 2)))
        frame_row.pack_start(scale, True, True, 0)
        page.pack_start(frame_row, False, False, 0)

        dynamic = Gtk.CheckButton(label=_("dynamic_length"))
        dynamic.set_active(bool(cfg["dynamicLength"]))
        dynamic.connect("toggled", lambda c: cfg.__setitem__(
            "dynamicLength", c.get_active()))
        page.pack_start(dynamic, False, False, 0)

        style_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        style_row.pack_start(Gtk.Label(label=_("pieces_style")), False, False, 0)
        style_combo = Gtk.ComboBoxText()
        style_combo.append("normal", _("style_normal"))
        style_combo.append("two", _("style_two"))
        style_combo.append("three", _("style_three"))
        style_combo.set_active_id(cfg["piecesStyle"])
        style_combo.connect("changed", lambda c: cfg.__setitem__(
            "piecesStyle", c.get_active_id() or "normal"))
        style_row.pack_start(style_combo, False, False, 0)
        page.pack_start(style_row, False, False, 0)

        page.pack_start(self._slider_row(
            _("corner_radius"), cfg, "cornerRadius", 0, 64, 1), False, False, 0)
        page.pack_start(self._slider_row(
            _("opacity"), cfg, "opacity", 10, 100, 1), False, False, 0)

        blur = Gtk.CheckButton(label=_("blur"))
        blur.set_active(bool(cfg["blurEnabled"]))
        blur.connect("toggled", self._on_blur_toggled, pos)
        page.pack_start(blur, False, False, 0)
        if cfg["blurEnabled"]:
            blur_row = self._slider_row(
                _("blur_radius"), cfg, "blurRadius", 1, 60, 1)
            blur_row.set_margin_start(18)
            page.pack_start(blur_row, False, False, 0)

    def _slider_row(self, label, cfg, key, low, high, step):
        row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        row.pack_start(Gtk.Label(label=label), False, False, 0)
        scale = Gtk.Scale.new_with_range(
            Gtk.Orientation.HORIZONTAL, low, high, step)
        scale.set_value(cfg[key])
        scale.set_draw_value(True)
        scale.set_digits(0)
        scale.connect("value-changed", lambda s: cfg.__setitem__(
            key, int(round(s.get_value()))))
        row.pack_start(scale, True, True, 0)
        return row

    def _on_blur_toggled(self, check, pos):
        self.config["panels"][pos]["blurEnabled"] = check.get_active()
        self.rebuild_panel_page(pos)

    def _on_copy_changed(self, combo, pos):
        self.config["panels"][pos]["copyFrom"] = combo.get_active_id() or ""
        self.rebuild_panel_page(pos)

    def _on_add_segment(self, _btn, pos, index):
        segments = self.config["panels"][pos]["segments"]
        segments.insert(index, {"image": "", "repeat": True,
                                "borderInner": "", "borderOuter": "",
                                "borderInnerRepeat": True,
                                "borderOuterRepeat": True})
        self.rebuild_panel_page(pos)

    def _on_floating(self, check, pos):
        self.config["panels"][pos]["floating"] = check.get_active()
        self.rebuild_panel_page(pos)
