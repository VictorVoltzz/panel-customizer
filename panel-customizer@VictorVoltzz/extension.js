/* Panel Customizer
 *
 * Personaliza o fundo de cada painel do Cinnamon com segmentos de
 * imagem (esquerda/centro/direita e quantos quadrantes extras o
 * usuario adicionar), tiras decorativas de borda interna/externa,
 * painel flutuante (com opcao de desligar com janela maximizada) e
 * escala das molduras dos aplicativos da lista de janelas.
 *
 * Configuracao: JSON na chave "config-json" das configuracoes da
 * extensao (editado pelo widget em CustomWidgets.py). Se
 * "useTheme" estiver ligado e o tema atual tiver
 * <tema>/cinnamon/panel-customizer.json, esse esquema do tema tem
 * prioridade e e recarregado ao trocar de tema ou ao salvar.
 * Sem esquema nenhum, cai para as pecas panel-left/center/right.png
 * do tema, como o prototipo Trellium Panel fazia.
 *
 * As pecas vivem numa camada logo abaixo do ator do painel (os
 * applets continuam do Cinnamon); as tiras de borda vivem no
 * windowGroup, abaixo das janelas, como decoracao.
 */

const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const St = imports.gi.St;
const Main = imports.ui.main;
const Settings = imports.ui.settings;

let GdkPixbuf = null;
try { GdkPixbuf = imports.gi.GdkPixbuf; } catch (e) {}
let Meta = null;
try { Meta = imports.gi.Meta; } catch (e) {}

const POSITIONS = ["top", "bottom", "left", "right"];
// PanelLoc: top=0, bottom=1, left=2, right=3
const LOC_NAME = { 0: "top", 1: "bottom", 2: "left", 3: "right" };

let meta = null;
let extSettings = null;
let userConfig = null;
let themeConfig = null;
let themeConfigDir = null;
let panels = new Map(); // ator do painel -> estado
let signalIds = [];
let watchdogId = 0;
let themeMonitor = null;
let cinnamonSettings = null;
// Modo seguro anti-crash (marcador encontrado na ativacao): toda
// config que passa por normalizeConfig sai sem comprimento dinamico
// nem blur, venha ela do usuario, do esquema do tema recarregado
// pelo monitor, da troca de tema ou do watchdog.
let safeMode = false;

function log(msg) {
    global.log("[panel-customizer] " + msg);
}

function defaultPanelConfig() {
    return {
        enabled: true,
        copyFrom: "",
        floating: false,
        floatingOnlyNoMaximized: true,
        gap: 8,
        frameScale: 1.0,
        dynamicLength: false,
        piecesStyle: "normal",
        cornerRadius: 0,
        opacity: 100,
        blurEnabled: false,
        blurRadius: 12,
        segments: [
            { image: "", repeat: false, borderInner: "", borderOuter: "",
              borderInnerRepeat: true, borderOuterRepeat: true },
            { image: "", repeat: true, borderInner: "", borderOuter: "",
              borderInnerRepeat: true, borderOuterRepeat: true },
            { image: "", repeat: false, borderInner: "", borderOuter: "",
              borderInnerRepeat: true, borderOuterRepeat: true },
        ],
    };
}

function defaultConfig() {
    let cfg = { version: 1, useTheme: true, panels: {}, enabledPanels: {} };
    for (let pos of POSITIONS)
        cfg.panels[pos] = defaultPanelConfig();
    cfg.panels.top.enabled = false;
    cfg.panels.left.enabled = false;
    cfg.panels.right.enabled = false;
    return cfg;
}

function normalizeConfig(raw) {
    let cfg = defaultConfig();
    if (!raw || typeof raw !== "object")
        return cfg;
    if (typeof raw.useTheme === "boolean")
        cfg.useTheme = raw.useTheme;
    // Ligar/desligar cada painel e escolha do usuario, nao do tema:
    // fica fora do esquema do tema e vale por cima dele.
    if (raw.enabledPanels) {
        for (let pos of POSITIONS)
            if (typeof raw.enabledPanels[pos] === "boolean")
                cfg.enabledPanels[pos] = raw.enabledPanels[pos];
    }
    if (raw.panels) {
        for (let pos of POSITIONS) {
            let p = raw.panels[pos];
            if (!p)
                continue;
            let d = cfg.panels[pos];
            for (let key of ["enabled", "floating", "floatingOnlyNoMaximized",
                             "dynamicLength", "blurEnabled"])
                if (typeof p[key] === "boolean") d[key] = p[key];
            if (["normal", "two", "three"].includes(p.piecesStyle))
                d.piecesStyle = p.piecesStyle;
            if (typeof p.cornerRadius === "number")
                d.cornerRadius = Math.max(0, Math.min(64, p.cornerRadius));
            if (typeof p.opacity === "number")
                d.opacity = Math.max(10, Math.min(100, p.opacity));
            if (typeof p.blurRadius === "number")
                d.blurRadius = Math.max(1, Math.min(60, p.blurRadius));
            if (typeof p.copyFrom === "string") d.copyFrom = p.copyFrom;
            if (typeof p.gap === "number") d.gap = Math.max(0, Math.min(64, p.gap));
            if (typeof p.frameScale === "number")
                d.frameScale = Math.max(0.5, Math.min(1.0, p.frameScale));
            if (Array.isArray(p.segments) && p.segments.length > 0) {
                d.segments = p.segments.map(s => ({
                    image: (s && s.image) || "",
                    repeat: !!(s && s.repeat),
                    borderInner: (s && s.borderInner) || "",
                    borderOuter: (s && s.borderOuter) || "",
                    borderInnerRepeat: !s || s.borderInnerRepeat !== false,
                    borderOuterRepeat: !s || s.borderOuterRepeat !== false,
                }));
            }
        }
    }
    // Ponto unico de neutralizacao do modo seguro: userConfig e
    // themeConfig so nascem aqui, entao nenhum caminho de recarga
    // (monitor do arquivo do tema, watchdog/stamp, troca de tema,
    // config do usuario) consegue reaplicar dinamico/blur depois
    // de um crash.
    if (safeMode) {
        for (let pos of POSITIONS) {
            cfg.panels[pos].dynamicLength = false;
            cfg.panels[pos].blurEnabled = false;
        }
    }
    return cfg;
}

function activeConfig() {
    if (userConfig && userConfig.useTheme && themeConfig)
        return themeConfig;
    return userConfig || defaultConfig();
}

function panelConfigFor(pos) {
    let cfg = activeConfig();
    let p = cfg.panels[pos];
    if (!p)
        return null;
    let enabled = (userConfig && userConfig.enabledPanels &&
                   typeof userConfig.enabledPanels[pos] === "boolean")
        ? userConfig.enabledPanels[pos] : p.enabled;
    if (!enabled)
        return null;
    let seen = new Set([pos]);
    while (p.copyFrom && cfg.panels[p.copyFrom] && !seen.has(p.copyFrom)) {
        seen.add(p.copyFrom);
        p = cfg.panels[p.copyFrom];
    }
    return p;
}

/* ---------- tema atual e esquema do tema ---------- */

function currentThemeName() {
    try {
        return new Gio.Settings({ schema_id: "org.cinnamon.theme" })
            .get_string("name");
    } catch (e) {
        return null;
    }
}

function themeDirs(name) {
    if (!name)
        return [];
    let home = GLib.get_home_dir();
    return [
        GLib.build_filenamev([home, ".themes", name]),
        GLib.build_filenamev([home, ".local", "share", "themes", name]),
        GLib.build_filenamev(["/usr/share/themes", name]),
    ];
}

let themeSchemeStamp = "";

function currentThemeSchemeStamp() {
    let name = currentThemeName();
    for (let dir of themeDirs(name)) {
        let file = GLib.build_filenamev([dir, "cinnamon", "panel-customizer.json"]);
        if (!GLib.file_test(file, GLib.FileTest.IS_REGULAR))
            continue;
        let mtime = 0;
        try {
            mtime = Gio.File.new_for_path(file)
                .query_info("time::modified", Gio.FileQueryInfoFlags.NONE, null)
                .get_modification_date_time().to_unix();
        } catch (e) {}
        return file + "|" + mtime;
    }
    return name + "|none";
}

function loadThemeConfig() {
    themeSchemeStamp = currentThemeSchemeStamp();
    themeConfig = null;
    themeConfigDir = null;
    if (themeMonitor) {
        try { themeMonitor.cancel(); } catch (e) {}
        themeMonitor = null;
    }
    let name = currentThemeName();
    for (let dir of themeDirs(name)) {
        let file = GLib.build_filenamev([dir, "cinnamon", "panel-customizer.json"]);
        if (!GLib.file_test(file, GLib.FileTest.IS_REGULAR))
            continue;
        try {
            let [ok, contents] = GLib.file_get_contents(file);
            if (ok) {
                themeConfig = normalizeConfig(
                    JSON.parse(imports.byteArray.toString(contents)));
                themeConfigDir = GLib.build_filenamev([dir, "cinnamon"]);
                log("esquema do tema " + name + " carregado de " + file);
            }
        } catch (e) {
            log("erro lendo " + file + ": " + e.message);
        }
        try {
            themeMonitor = Gio.File.new_for_path(file)
                .monitor_file(Gio.FileMonitorFlags.NONE, null);
            themeMonitor.connect("changed", () => {
                loadThemeConfig();
                rebuildAll();
            });
        } catch (e) {}
        break;
    }
}

/* Pecas panel-left/center/right.png do tema, como fallback quando o
 * segmento nao tem imagem propria. */
function themeFallbackPieces() {
    let name = currentThemeName();
    // So a pasta assets do tema (raiz ou cinnamon/). Pecas que so
    // existem em gtk-3.0/assets etc. nao sao do painel: sem pecas
    // aqui, o painel fica com o fundo do CSS do tema.
    let subs = ["cinnamon/assets", "assets"];
    for (let dir of themeDirs(name)) {
        for (let sub of subs) {
            let base = GLib.build_filenamev([dir, sub]);
            let files = ["panel-left.png", "panel-center.png", "panel-right.png"]
                .map(f => GLib.build_filenamev([base, f]));
            if (files.every(f => GLib.file_test(f, GLib.FileTest.IS_REGULAR)))
                return files;
        }
    }
    return null;
}

function resolveImage(path) {
    if (!path)
        return "";
    if (path.startsWith("~/"))
        path = GLib.build_filenamev([GLib.get_home_dir(), path.slice(2)]);
    if (GLib.path_is_absolute(path))
        return path;
    if (themeConfigDir) {
        let candidate = GLib.build_filenamev([themeConfigDir, path]);
        if (GLib.file_test(candidate, GLib.FileTest.IS_REGULAR))
            return candidate;
    }
    if (meta && meta.path)
        return GLib.build_filenamev([meta.path, path]);
    return path;
}

function imageSize(path) {
    if (GdkPixbuf) {
        try {
            let pb = GdkPixbuf.Pixbuf.new_from_file(path);
            if (pb && pb.get_width() > 0)
                return { width: pb.get_width(), height: pb.get_height() };
        } catch (e) {}
    }
    return { width: 64, height: 64 };
}

/* ---------- pecas e layout ---------- */

function makePiece(path) {
    let actor = new St.Widget({ reactive: false });
    actor._pcPath = path;
    actor._pcNatural = path ? imageSize(path) : { width: 64, height: 64 };
    actor._pcStyle = null;
    return actor;
}

/* Pre-escala a imagem para o tamanho exato de exibicao com filtro de
 * alta qualidade e guarda em cache. O St escala a textura no shader
 * sem mipmaps, entao reduzir uma imagem grande direto no painel
 * serrilha; exibindo 1:1 a partir do cache, o serrilhado some.
 * SVG e rasterizado ja no tamanho certo pelo GdkPixbuf. */
function scaledImagePath(path, width, height, rotate) {
    if (!GdkPixbuf || width <= 0 || height <= 0)
        return path;
    try {
        let mtime = 0;
        try {
            mtime = Gio.File.new_for_path(path)
                .query_info("time::modified", Gio.FileQueryInfoFlags.NONE, null)
                .get_modification_date_time().to_unix();
        } catch (e) {}
        let key = GLib.compute_checksum_for_string(
            GLib.ChecksumType.MD5,
            path + "|" + mtime + "|" + width + "x" + height + (rotate ? "|r90" : ""), -1);
        let dir = GLib.build_filenamev(
            [GLib.get_user_cache_dir(), "panel-customizer"]);
        let cached = GLib.build_filenamev([dir, key + ".png"]);
        if (GLib.file_test(cached, GLib.FileTest.IS_REGULAR))
            return cached;
        GLib.mkdir_with_parents(dir, 0o755);
        let pixbuf = GdkPixbuf.Pixbuf.new_from_file_at_scale(
            path, width, height, false);
        if (!pixbuf)
            return path;
        if (rotate)
            pixbuf = pixbuf.rotate_simple(GdkPixbuf.PixbufRotation.CLOCKWISE);
        // Temporario + rename: um crash no meio do savev nao deixa
        // PNG truncado no cache (que depois seria servido como bom).
        let tmp = cached + ".tmp";
        pixbuf.savev(tmp, "png", [], []);
        try {
            Gio.File.new_for_path(tmp).move(
                Gio.File.new_for_path(cached),
                Gio.FileCopyFlags.OVERWRITE, null, null);
        } catch (e) {
            try { Gio.File.new_for_path(tmp).delete(null); } catch (e2) {}
            if (!GLib.file_test(cached, GLib.FileTest.IS_REGULAR))
                throw e;
        }
        return cached;
    } catch (e) {
        log("pre-escala falhou para " + path + ": " + e.message);
        return path;
    }
}

function stylePiece(actor, areaLength, thickness, repeat, alignEnd, vertical) {
    if (!actor._pcPath) {
        if (actor._pcStyle !== "") {
            actor._pcStyle = "";
            actor.set_style("background-color: transparent;");
        }
        return;
    }
    let natural = actor._pcNatural;
    let tile = Math.max(1, Math.round(natural.width * thickness / natural.height));
    let imgLen = repeat ? tile : Math.min(tile, Math.round(areaLength));
    let x = alignEnd ? Math.max(0, Math.round(areaLength) - imgLen) : 0;
    // Painel vertical: a imagem e girada 90 graus no cache (o eixo
    // longo dela vira o eixo vertical do painel) em vez de girar a
    // camada inteira, que o Clutter cortava.
    let displayPath = scaledImagePath(
        actor._pcPath, imgLen, Math.round(thickness), vertical);
    let path = displayPath.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    let size = vertical
        ? Math.round(thickness) + "px " + imgLen + "px"
        : imgLen + "px " + Math.round(thickness) + "px";
    let position = vertical ? "0 " + x + "px" : x + "px 0";
    let style =
        "background-image: url(\"" + path + "\");" +
        "background-size: " + size + ";" +
        "background-repeat: " + (repeat ? "repeat" : "no-repeat") + ";" +
        "background-position: " + position + ";" +
        (actor._pcRadiusCss
            ? "border-radius: " + actor._pcRadiusCss + ";" : "") +
        "padding: 0; margin: 0;";
    if (actor._pcStyle !== style) {
        actor._pcStyle = style;
        actor.set_style(style);
    }
}

/* Calcula as areas dos segmentos ao longo do comprimento do painel.
 * Primeiro segmento ancorado no inicio, ultimo no fim, os do meio
 * dividem igualmente o que sobra. Retorna [{offset, length}]. */
function segmentAreas(segments, naturals, length, thickness) {
    let n = segments.length;
    let areas = new Array(n);
    if (n === 1) {
        areas[0] = { offset: 0, length: length };
        return areas;
    }
    let naturalLen = i => naturals[i].width * thickness / naturals[i].height;
    let startLen = naturalLen(0);
    let endLen = naturalLen(n - 1);
    // Painel curto (comprimento dinamico): encolhe as pontas
    // proporcionalmente para o centro nao sumir.
    let maxEnds = length * 2 / 3;
    if (startLen + endLen > maxEnds && startLen + endLen > 0) {
        let scale = maxEnds / (startLen + endLen);
        startLen *= scale;
        endLen *= scale;
    }
    areas[0] = { offset: 0, length: startLen };
    areas[n - 1] = { offset: length - endLen, length: endLen };
    let middle = n - 2;
    if (middle > 0) {
        let rest = Math.max(0, length - startLen - endLen);
        let each = rest / middle;
        for (let i = 1; i < n - 1; i++)
            areas[i] = { offset: startLen + each * (i - 1), length: each };
    }
    return areas;
}

function layoutPieces(state, length, thickness, vertical, sections) {
    let cfg = state.config;
    let segments = cfg.segments;
    let stripT = Math.max(4, Math.round(thickness / 2));
    let innerIsBefore = state.position === "bottom" || state.position === "right";
    if (!sections || !sections.length)
        sections = [{ offset: 0, length: length }];

    state.sectionSets.forEach((set, sIdx) => {
        // Zona vazia (ex.: sem applets no centro) gera menos secoes
        // que conjuntos: o conjunto excedente fica escondido, em vez
        // de desenhar por cima da ultima secao.
        if (sIdx >= sections.length) {
            if (set.overlay)
                set.overlay.visible = false;
            for (let strip of set.bordersBefore.concat(set.bordersAfter))
                strip.visible = false;
            return;
        }
        let section = sections[sIdx];
        for (let strip of set.bordersBefore.concat(set.bordersAfter))
            strip.visible = section.length > 0;
        let naturals = set.pieces.map(p => p._pcNatural);
        let areas = segmentAreas(segments, naturals, section.length, thickness);
        if (set.overlay) {
            set.overlay.visible = section.length > 0;
            if (vertical) {
                set.overlay.set_position(0, Math.round(section.offset));
                set.overlay.set_size(Math.round(thickness), Math.round(section.length));
            } else {
                set.overlay.set_position(Math.round(section.offset), 0);
                set.overlay.set_size(Math.round(section.length), Math.round(thickness));
            }
        }
        for (let i = 0; i < segments.length; i++) {
            let area = areas[i];
            let piece = set.pieces[i];
            if (vertical) {
                piece.set_position(0, Math.round(area.offset));
                piece.set_size(Math.round(thickness), Math.round(area.length));
            } else {
                piece.set_position(Math.round(area.offset), 0);
                piece.set_size(Math.round(area.length), Math.round(thickness));
            }
            let isMiddle = i > 0 && i < segments.length - 1;
            let alignEnd = isMiddle && i === segments.length - 2 && segments.length > 3;
            stylePiece(piece, area.length, thickness, segments[i].repeat, alignEnd, vertical);

            // Tiras de borda, com repetir proprio (separado do centro).
            let strips = [
                { actor: set.bordersBefore[i],
                  repeat: innerIsBefore ? segments[i].borderInnerRepeat
                                        : segments[i].borderOuterRepeat,
                  cross: -stripT },
                { actor: set.bordersAfter[i],
                  repeat: innerIsBefore ? segments[i].borderOuterRepeat
                                        : segments[i].borderInnerRepeat,
                  cross: thickness },
            ];
            for (let strip of strips) {
                let along = section.offset + area.offset;
                if (vertical) {
                    strip.actor.set_position(Math.round(strip.cross), Math.round(along));
                    strip.actor.set_size(stripT, Math.round(area.length));
                } else {
                    strip.actor.set_position(Math.round(along), Math.round(strip.cross));
                    strip.actor.set_size(Math.round(area.length), stripT);
                }
                stylePiece(strip.actor, area.length, stripT,
                           strip.repeat !== false, false, vertical);
            }
        }
    });
}

/* ---------- janela maximizada / floating ---------- */

/* Geometria real do ator do painel. Nao usar actor.width/height:
 * no Panel do Cinnamon, .height e a altura configurada (110 num
 * painel vertical de 110px de largura), nao a alocacao de verdade
 * -- era isso que fazia o painel vertical so preencher o topo. */
function panelGeometry(actor) {
    try {
        let box = actor.get_allocation_box();
        if (box && box.x2 > box.x1 && box.y2 > box.y1)
            return { x: box.x1, y: box.y1,
                     width: box.x2 - box.x1, height: box.y2 - box.y1 };
    } catch (e) {}
    return { x: actor.x, y: actor.y,
             width: actor.get_width(), height: actor.get_height() };
}

function panelMonitor(actor) {
    let geo = panelGeometry(actor);
    let cx = geo.x + geo.width / 2;
    let cy = geo.y + geo.height / 2;
    let n = global.display.get_n_monitors();
    for (let i = 0; i < n; i++) {
        let g = global.display.get_monitor_geometry(i);
        if (cx >= g.x && cx < g.x + g.width && cy >= g.y && cy < g.y + g.height)
            return i;
    }
    return 0;
}

function anyMaximizedOnMonitor(monitor) {
    try {
        for (let actor of global.get_window_actors()) {
            let win = actor.metaWindow || actor.get_meta_window();
            if (!win || win.get_monitor() !== monitor)
                continue;
            if (win.minimized)
                continue;
            let maximized = false;
            try { maximized = win.get_maximized() !== 0; } catch (e) {}
            let tiled = false;
            try { tiled = win.tile_mode !== undefined && win.tile_mode !== 0; } catch (e) {}
            if (maximized || tiled)
                return true;
        }
    } catch (e) {}
    return false;
}

function floatingActive(state) {
    let cfg = state.config;
    if (!cfg.floating)
        return false;
    if (!cfg.floatingOnlyNoMaximized)
        return true;
    return !anyMaximizedOnMonitor(panelMonitor(state.actor));
}

/* ---------- molduras dos aplicativos ---------- */

function applyFrameScale(state) {
    let scale = state.config.frameScale || 1.0;
    let walk = actor => {
        let cls = "";
        try { cls = actor.get_style_class_name() || ""; } catch (e) {}
        if (cls.includes("grouped-window-list-item-box") ||
            cls.includes("window-list-item-box")) {
            try {
                actor.set_pivot_point(0.5, 0.5);
                actor.set_scale(scale, scale);
            } catch (e) {}
        }
        let children = [];
        try { children = actor.get_children(); } catch (e) {}
        for (let child of children)
            walk(child);
    };
    walk(state.actor);
}

function resetFrameScale(actor) {
    let walk = a => {
        let cls = "";
        try { cls = a.get_style_class_name() || ""; } catch (e) {}
        if (cls.includes("grouped-window-list-item-box") ||
            cls.includes("window-list-item-box")) {
            try { a.set_scale(1, 1); } catch (e) {}
        }
        let children = [];
        try { children = a.get_children(); } catch (e) {}
        for (let child of children)
            walk(child);
    };
    walk(actor);
}

/* ---------- attach / detach / sync ---------- */

function positionName(panel, actor) {
    if (panel && typeof panel.panelPosition === "number" &&
        LOC_NAME[panel.panelPosition])
        return LOC_NAME[panel.panelPosition];
    let geo = panelGeometry(actor);
    return geo.height > geo.width ? "right" : "bottom";
}

function sectionCount(style) {
    return style === "three" ? 3 : (style === "two" ? 2 : 1);
}

function buildPieces(state) {
    let cfg = state.config;
    let fallback = themeFallbackPieces();
    let n = cfg.segments.length;
    let innerIsBefore = state.position === "bottom" || state.position === "right";
    state.sectionSets = [];
    for (let s = 0; s < sectionCount(cfg.piecesStyle); s++) {
        let set = { pieces: [], bordersBefore: [], bordersAfter: [], overlay: null };
        for (let i = 0; i < n; i++) {
            let seg = cfg.segments[i];
            let image = resolveImage(seg.image);
            if (!image && fallback) {
                image = i === 0 ? fallback[0] : (i === n - 1 ? fallback[2] : fallback[1]);
            }
            let piece = makePiece(image);
            // Arredondamento so nos cantos externos da peca: arredondar
            // cada segmento abriria entalhes nas juntas entre eles.
            let radius = Math.round(cfg.cornerRadius || 0);
            let vertical = state.position === "left" || state.position === "right";
            if (radius > 0 && n === 1)
                piece._pcRadiusCss = radius + "px";
            else if (radius > 0 && i === 0)
                piece._pcRadiusCss = vertical
                    ? radius + "px " + radius + "px 0 0"
                    : radius + "px 0 0 " + radius + "px";
            else if (radius > 0 && i === n - 1)
                piece._pcRadiusCss = vertical
                    ? "0 0 " + radius + "px " + radius + "px"
                    : "0 " + radius + "px " + radius + "px 0";
            else
                piece._pcRadiusCss = "";
            set.pieces.push(piece);
            let before = innerIsBefore ? seg.borderInner : seg.borderOuter;
            let after = innerIsBefore ? seg.borderOuter : seg.borderInner;
            set.bordersBefore.push(makePiece(resolveImage(before)));
            set.bordersAfter.push(makePiece(resolveImage(after)));
        }
        state.sectionSets.push(set);
    }
    state.pieces = state.sectionSets[0].pieces;
    state.bordersBefore = state.sectionSets[0].bordersBefore;
    state.bordersAfter = state.sectionSets[0].bordersAfter;
}

/* O Clutter.BlurEffect nao tem propriedade de raio (quem tem e o
 * Shell.BlurEffect do GNOME, que o Cinnamon nao expoe): passar
 * {radius: ...} no construtor lanca erro. A intensidade aqui vem
 * de empilhar passadas do efeito, em faixas conforme o raio. */
function blurPassesFor(radius) {
    if (radius <= 8) return 1;
    if (radius <= 20) return 2;
    if (radius <= 40) return 3;
    return 4;
}

function applyBlurPasses(state) {
    if (!state.blurActor)
        return;
    let passes = blurPassesFor(Math.round(state.config.blurRadius || 12));
    if (passes === state.blurPasses)
        return;
    state.blurActor.clear_effects();
    for (let i = 0; i < passes; i++)
        state.blurActor.add_effect(new Clutter.BlurEffect());
    state.blurPasses = passes;
}

function attach(panel) {
    let actor = (panel && panel.actor) ? panel.actor : panel;
    if (!actor || panels.has(actor))
        return;
    let position = positionName(panel, actor);
    let config = panelConfigFor(position);
    if (!config)
        return;

    let state = {
        panel: panel,
        actor: actor,
        position: position,
        config: config,
        savedStyles: [],
        signalIds: [],
        overlay: null,
        borderLayer: null,
    };

    try {
        buildPieces(state);
        state.hasPieces = state.pieces.concat(state.bordersBefore, state.bordersAfter)
            .some(piece => !!piece._pcPath);
        if (state.hasPieces)
            log("painel " + position + ": pecas [" +
                state.pieces.map(p => p._pcPath || "-").join(", ") + "]");
        if (!state.hasPieces && !config.floating && !config.dynamicLength &&
            !config.blurEnabled && (config.cornerRadius || 0) === 0 &&
            (config.opacity || 100) === 100 &&
            (config.frameScale || 1.0) === 1.0) {
            // Nada para desenhar nem ajustar: nao toca no painel,
            // o fundo fica sendo o do CSS do tema.
            return;
        }

        // Fundo do CSS desligado (borda/sombra do tema continuam).
        let targets = [actor];
        if (panel) {
            for (let zone of [panel._leftBox, panel._centerBox, panel._rightBox]) {
                if (zone)
                    targets.push(zone);
            }
        }
        state.targets = targets;
        for (let target of targets) {
            state.savedStyles.push({ actor: target, style: target.style });
        }

        state.overlay = new Clutter.Actor({ reactive: false });
        state.borderLayer = new Clutter.Actor({ reactive: false });
        for (let set of state.sectionSets) {
            set.overlay = new Clutter.Actor({ reactive: false });
            set.overlay.clip_to_allocation = true;
            for (let piece of set.pieces)
                set.overlay.add_child(piece);
            state.overlay.add_child(set.overlay);
            for (let strip of set.bordersBefore.concat(set.bordersAfter))
                state.borderLayer.add_child(strip);
        }

        // Blur do fundo atras do painel (desligado por padrao):
        // ator de fundo do monitor recortado no retangulo do painel,
        // com efeito de blur. Se o compositor nao expuser, ignora.
        state.blurActor = null;
        state.blurPasses = 0;
        if (config.blurEnabled && Meta && Meta.BackgroundActor) {
            try {
                let monitor = panelMonitor(actor);
                // meta_display e propriedade de construcao do
                // MetaBackgroundActor no Muffin; sem ela ele nao pinta.
                let bg = new Meta.BackgroundActor({
                    meta_display: global.display,
                    monitor: monitor,
                });
                bg.reactive = false;
                state.blurActor = bg;
                applyBlurPasses(state);
            } catch (e) {
                log("blur indisponivel: " + e.message);
                state.blurActor = null;
            }
        }
        // Abaixo das janelas: decoracao que a janela maximizada cobre.
        if (Main.windowGroup)
            Main.windowGroup.insert_child_at_index(state.borderLayer, 0);

        let sync = () => syncPanel(state);
        state.sync = sync;
        for (let sig of ["notify::x", "notify::y", "notify::visible",
                         "notify::width", "notify::height", "destroy"]) {
            try {
                state.signalIds.push(actor.connect(sig,
                    sig === "destroy" ? () => detach(actor) : sync));
            } catch (e) {
                log("sinal " + sig + " indisponivel: " + e.message);
            }
        }

        try {
            state.displaySignalId = global.display.connect(
                "notify::focus-window", sync);
        } catch (e) {}
        panels.set(actor, state);
        syncPanel(state);
        log("painel " + position + " personalizado (" +
            panelGeometry(actor).width + "x" + panelGeometry(actor).height + ")");
    } catch (e) {
        log("falha ao aplicar no painel " + position + ", revertendo: " + e.message);
        panels.delete(actor);
        cleanupState(state);
    }
}

function cleanupState(state) {
    for (let id of state.signalIds || []) {
        try { state.actor.disconnect(id); } catch (e) {}
    }
    if (state.displaySignalId) {
        try { global.display.disconnect(state.displaySignalId); } catch (e) {}
        state.displaySignalId = 0;
    }
    try { if (state.overlay) state.overlay.destroy(); } catch (e) {}
    try { if (state.borderLayer) state.borderLayer.destroy(); } catch (e) {}
    try { if (state.blurActor) state.blurActor.destroy(); } catch (e) {}
    for (let saved of state.savedStyles || []) {
        try { saved.actor.style = saved.style; } catch (e) {}
    }
    try { resetFrameScale(state.actor); } catch (e) {}
}

function detach(actor) {
    let state = panels.get(actor);
    if (!state)
        return;
    panels.delete(actor);
    cleanupState(state);
}

function zoneActors(state) {
    let panel = state.panel;
    if (!panel)
        return [];
    return [panel._leftBox, panel._centerBox, panel._rightBox].filter(z => z);
}

/* Comprimento natural do conteudo (soma das zonas), para o
 * comprimento dinamico encolher o painel ao redor dos itens. */
function contentLength(state, vertical) {
    // Soma o tamanho natural dos ITENS de cada zona, nao o da zona:
    // zona com filho expansivel (lista de janelas) reporta a
    // alocacao inteira da lateral, e o dinamico travava no
    // tamanho cheio ao iniciar a sessao.
    let total = 0;
    for (let zone of zoneActors(state)) {
        let zoneTotal = 0;
        try {
            for (let child of zone.get_children()) {
                if (!child.visible)
                    continue;
                let pref = vertical ? child.get_preferred_height(-1)
                                    : child.get_preferred_width(-1);
                zoneTotal += Math.max(0, pref[1] || 0);
            }
        } catch (e) {}
        if (zoneTotal === 0) {
            try {
                let pref = vertical ? zone.get_preferred_height(-1)
                                    : zone.get_preferred_width(-1);
                zoneTotal = Math.max(0, pref[1] || 0);
            } catch (e) {}
        }
        total += zoneTotal;
    }
    return total;
}

/* Secoes ao longo do painel para os estilos duas/tres pecas,
 * seguindo as zonas esquerda/centro/direita do Cinnamon. */
function sectionRects(state, length, vertical, insetAlong) {
    let style = state.config.piecesStyle;
    if (style === "normal" || !state.panel)
        return [{ offset: 0, length: length }];
    let zones = zoneActors(state).map(zone => {
        let box = zone.get_allocation_box();
        return vertical
            ? { offset: box.y1 - insetAlong, length: box.y2 - box.y1 }
            : { offset: box.x1 - insetAlong, length: box.x2 - box.x1 };
    }).filter(z => z.length > 0);
    if (zones.length < 2)
        return [{ offset: 0, length: length }];
    let rects;
    if (style === "two" && zones.length >= 3) {
        let first = zones[0];
        let last = zones[zones.length - 1];
        rects = [first,
                 { offset: zones[1].offset,
                   length: last.offset + last.length - zones[1].offset }];
    } else {
        rects = zones;
    }
    // Respiro entre as pecas.
    let gapBetween = 6;
    return rects.map((r, i) => {
        let start = r.offset + (i > 0 ? gapBetween / 2 : 0);
        let end = r.offset + r.length -
            (i < rects.length - 1 ? gapBetween / 2 : 0);
        start = Math.max(0, Math.min(start, length));
        end = Math.max(start, Math.min(end, length));
        return { offset: start, length: end - start };
    });
}



function syncPanel(state) {
    let actor = state.actor;
    if (!actor || state.syncing)
        return;
    state.syncing = true;
    try {
        syncPanelInner(state);
    } finally {
        state.syncing = false;
    }
}

function syncPanelInner(state) {
    let actor = state.actor;
    // Fullscreen em foco sem modal: nao tocar em nada. Mexer no
    // painel a cada sync forca o compositor a desenhar o chrome
    // sobre o jogo; parado, o unredirect cobre painel e pecas.
    try {
        let win = global.display.focus_window;
        let coversMonitor = false;
        if (win) {
            // Janela cobre o monitor inteiro: jogo borderless sim,
            // janela maximizada nao (para nos struts, ex. 2560x1040
            // num monitor 2560x1080) - e ela cobre o retangulo do
            // painel vertical com ocultacao inteligente, entao
            // cobrir o painel nao serve de criterio.
            let mg = global.display.get_monitor_geometry(win.get_monitor());
            let r = win.get_frame_rect();
            coversMonitor = r.x <= mg.x + 4 && r.y <= mg.y + 4 &&
                r.x + r.width >= mg.x + mg.width - 4 &&
                r.y + r.height >= mg.y + mg.height - 4;
        }
        let covered = win && (win.is_fullscreen() || coversMonitor) &&
            Main.modalCount === 0 &&
            !(Main.overview && Main.overview.visible) &&
            !(Main.expo && Main.expo.visible) &&
            win.get_monitor() === panelMonitor(actor);
        for (let layer of [state.overlay, state.blurActor]) {
            if (layer && layer.visible === !!covered)
                layer.visible = !covered;
        }
        if (covered)
            return;
    } catch (e) {}
    let geo = panelGeometry(actor);
    if (geo.width <= 0 || geo.height <= 0)
        return;
    let cfg = state.config;
    let vertical = state.position === "left" || state.position === "right";
    let floating = floatingActive(state);
    let gap = floating ? Math.round(cfg.gap || 0) : 0;
    let fullLength = vertical ? geo.height : geo.width;

    // Margem ao longo do painel: gap do flutuante e, com comprimento
    // dinamico, o quanto sobra dos dois lados do conteudo.
    let side = gap;
    if (cfg.dynamicLength) {
        // A margem encolhe a alocacao, o que encolhe o tamanho
        // preferido de listas de janelas, o que aumentaria a margem:
        // realimentacao que derrubou o Cinnamon. Por isso o lado e
        // calculado uma vez por conjunto de itens (assinatura =
        // quantidade de filhos das zonas) e so muda com histerese.
        let content = contentLength(state, vertical) + 24;
        let computed = gap;
        if (content > 0 && content < fullLength)
            computed = Math.max(gap, Math.round((fullLength - content) / 2));
        if (typeof state.dynamicSide !== "number") {
            state.dynamicSide = computed;
        } else if (computed < state.dynamicSide) {
            // Painel crescendo (conteudo aumentou, ex. applets
            // carregando ao iniciar): direto ao tamanho, sem
            // realimentacao - quem realimenta e encolher.
            state.dynamicSide = computed;
        } else if (computed - state.dynamicSide >= 24) {
            // Encolhendo: passo maximo por sync, para nao oscilar
            // com a realimentacao do tamanho preferido.
            state.dynamicSide += Math.min(48, computed - state.dynamicSide);
        }
        side = Math.max(gap, Math.round(state.dynamicSide));
    } else {
        state.dynamicSide = undefined;
    }

    let base = state.savedStyles.length ? (state.savedStyles[0].style || "") : "";
    let noBackground = state.hasPieces
        ? "background-image: none; background-color: transparent;" : "";
    let margin = vertical
        ? "padding: " + side + "px " + gap + "px;"
        : "padding: " + gap + "px " + side + "px;";
    let radius = Math.round(cfg.cornerRadius || 0);
    // Com flutuante/dinamico, a borda do CSS do tema pintaria a
    // caixa inteira do painel (toda a lateral), nao o retangulo
    // encolhido: desliga borda/sombra do ator nesses modos.
    let noBorder = (gap > 0 || side > gap)
        ? "border: none; border-width: 0px; border-image: none;" +
          "outline: none;" +
          // O St ignora "box-shadow: none": zera com valores.
          "box-shadow: 0px 0px 0px 0px rgba(0,0,0,0);" +
          "background-image: none; background-color: transparent;" +
          // O tema pinta o painel com background-gradient: sem
          // zerar o degradê, ele fica como sombra na lateral toda.
          "background-gradient-start: rgba(0,0,0,0);" +
          "background-gradient-end: rgba(0,0,0,0);"
        : "";
    let wanted = base + noBackground + margin + noBorder +
        (radius > 0 ? "border-radius: " + radius + "px;" : "");
    if (actor.style !== wanted)
        actor.style = wanted;
    for (let i = 1; i < state.savedStyles.length; i++) {
        let zone = state.savedStyles[i].actor;
        let zoneWanted = (state.savedStyles[i].style || "") + noBackground + noBorder;
        if (zone.style !== zoneWanted)
            zone.style = zoneWanted;
    }

    // Overlay (e blur) irmao do painel no uiGroup, rebaixado
    // logo abaixo dos paineis pela API do PanelManager: empilha
    // com o painel, entao fullscreen cobre as pecas junto.
    let parent = actor.get_parent();
    if (parent) {
        for (let layer of [state.blurActor, state.overlay]) {
            if (!layer)
                continue;
            if (layer.get_parent() !== parent) {
                if (layer.get_parent())
                    layer.get_parent().remove_child(layer);
                parent.insert_child_below(layer, actor);
            }
            try {
                if (Main.panelManager &&
                    typeof Main.panelManager.lowerActorBelowPanels === "function")
                    Main.panelManager.lowerActorBelowPanels(layer, parent);
            } catch (e) {}
        }
    }

    let x = geo.x + (vertical ? gap : side);
    let y = geo.y + (vertical ? side : gap);
    let w = Math.max(0, geo.width - (vertical ? gap : side) * 2);
    let h = Math.max(0, geo.height - (vertical ? side : gap) * 2);
    let length = vertical ? h : w;
    let thickness = vertical ? w : h;

    let opacity = Math.round(255 * Math.max(10, Math.min(100, cfg.opacity || 100)) / 100);
    if (state.overlay) {
        state.overlay.rotation_angle_z = 0;
        state.overlay.opacity = opacity;
        state.overlay.set_size(Math.round(w), Math.round(h));
        state.overlay.set_position(Math.round(x), Math.round(y));
    }
    if (state.borderLayer) {
        state.borderLayer.rotation_angle_z = 0;
        state.borderLayer.opacity = opacity;
        state.borderLayer.set_size(Math.round(w), Math.round(h));
        state.borderLayer.set_position(Math.round(x), Math.round(y));
    }
    if (state.blurActor) {
        try {
            let monitor = panelMonitor(actor);
            let mg = global.display.get_monitor_geometry(monitor);
            state.blurActor.set_position(mg.x, mg.y);
            state.blurActor.set_size(mg.width, mg.height);
            state.blurActor.set_clip(x - mg.x, y - mg.y, w, h);
            applyBlurPasses(state);
        } catch (e) {}
    }
    layoutPieces(state, length, thickness, vertical,
                 sectionRects(state, length, vertical, side));
    applyFrameScale(state);
}

function allPanels() {
    let list = [];
    try {
        if (Main.panelManager && typeof Main.panelManager.getPanels === "function")
            list = Main.panelManager.getPanels() || [];
        else if (Main.panelManager && Main.panelManager.panels)
            list = Main.panelManager.panels;
    } catch (e) {}
    return (Array.isArray(list) ? list : Object.values(list)).filter(p => p);
}

function refresh() {
    // Esquema do tema apareceu/mudou (ex.: "Salvar no tema atual"
    // criando o arquivo pela primeira vez, quando ainda nao havia
    // monitor nele): recarrega e reaplica sem precisar reativar.
    if (currentThemeSchemeStamp() !== themeSchemeStamp) {
        loadThemeConfig();
        rebuildAll();
        return;
    }
    // Marcador anti-crash antes de qualquer attach/sync arriscado
    // (watchdog, foco, janela maximizada): se a config efetiva tem
    // dinamico/blur, o marcador fica presente enquanto esses
    // paineis estiverem aplicados -- escrita uma vez, nao a cada
    // sync; um crash no meio de um sync deixa o marcador para a
    // proxima ativacao entrar em modo seguro.
    if (configHasRisk(activeConfig()))
        ensureCrashMarker();
    for (let panel of allPanels()) {
        let actor = (panel && panel.actor) ? panel.actor : panel;
        if (!actor)
            continue;
        let state = panels.get(actor);
        if (state) {
            // config pode ter mudado de posicao/habilitado
            let config = panelConfigFor(state.position);
            if (!config) {
                detach(actor);
                continue;
            }
            syncPanel(state);
        } else {
            attach(panel);
        }
    }
    // Sem nenhum painel arriscado aplicado, o marcador nao tem
    // razao de existir (inclusive no modo seguro, onde a config
    // ja vem neutralizada: a sessao seguinte volta ao normal).
    if (!attachedHasRisk())
        clearCrashMarker();
}

/* Marcador anti-crash: presente enquanto comprimento dinamico ou
 * blur estiverem aplicados (gravado antes de aplicar, removido ao
 * desativar limpo ou quando o risco sai). Se o Cinnamon cair com
 * ele presente, a proxima ativacao entra em modo seguro (sem
 * dinamico nem blur), em vez de repetir o crash a cada login. */
function crashMarkerFile() {
    return GLib.build_filenamev(
        [GLib.get_user_cache_dir(), "panel-customizer", "applying"]);
}

function configHasRisk(cfg) {
    if (!cfg || !cfg.panels)
        return false;
    return POSITIONS.some(pos => {
        let p = cfg.panels[pos];
        return p && (p.dynamicLength || p.blurEnabled);
    });
}

function attachedHasRisk() {
    for (let state of panels.values()) {
        if (state.config &&
            (state.config.dynamicLength || state.config.blurEnabled))
            return true;
    }
    return false;
}

function ensureCrashMarker() {
    try {
        if (GLib.file_test(crashMarkerFile(), GLib.FileTest.IS_REGULAR))
            return; // ja presente: nada de reescrever a cada sync
        GLib.mkdir_with_parents(GLib.path_get_dirname(crashMarkerFile()), 0o755);
        GLib.file_set_contents(crashMarkerFile(), "1");
    } catch (e) {}
}

function clearCrashMarker() {
    try {
        if (GLib.file_test(crashMarkerFile(), GLib.FileTest.IS_REGULAR))
            Gio.File.new_for_path(crashMarkerFile()).delete(null);
    } catch (e) {}
}

function rebuildAll() {
    if (configHasRisk(activeConfig()))
        ensureCrashMarker();
    for (let actor of Array.from(panels.keys()))
        detach(actor);
    refresh(); // mantem o marcador se o risco continuar aplicado
}

/* ---------- ciclo de vida ---------- */

function userConfigFile() {
    return GLib.build_filenamev(
        [GLib.get_user_config_dir(), "panel-customizer", "config.json"]);
}

let configMonitor = null;

function onConfigChanged() {
    // ~/.config/panel-customizer/config.json, quando existe, tem
    // prioridade: e a ponte do botao Aplicar do editor e do
    // settings.py avulso.
    let text = null;
    try {
        let [ok, contents] = GLib.file_get_contents(userConfigFile());
        if (ok)
            text = imports.byteArray.toString(contents);
    } catch (e) {}
    if (!text) {
        try { text = extSettings.getValue("config-json"); } catch (e) {}
    }
    try {
        userConfig = normalizeConfig(JSON.parse(text || "{}"));
    } catch (e) {
        log("config invalida, usando padrao: " + e.message);
        userConfig = defaultConfig();
    }
    // Modo seguro: a neutralizacao ja aconteceu dentro de
    // normalizeConfig, tanto para userConfig quanto themeConfig.
    loadThemeConfig();
    rebuildAll();
}

function init(metaData) {
    meta = metaData;
}

function enable() {
    safeMode = GLib.file_test(crashMarkerFile(), GLib.FileTest.IS_REGULAR);
    if (safeMode)
        log("marcador de crash encontrado: modo seguro " +
            "(comprimento dinamico e blur desligados nesta sessao)");
    extSettings = new Settings.ExtensionSettings(
        { configJson: "" }, meta.uuid);
    try {
        extSettings.bind("config-json", "configJson", onConfigChanged);
    } catch (e) {
        log("bind config-json falhou: " + e.message);
    }
    onConfigChanged();
    try {
        let dir = GLib.build_filenamev(
            [GLib.get_user_config_dir(), "panel-customizer"]);
        GLib.mkdir_with_parents(dir, 0o755);
        configMonitor = Gio.File.new_for_path(userConfigFile())
            .monitor_file(Gio.FileMonitorFlags.NONE, null);
        configMonitor.connect("changed", onConfigChanged);
    } catch (e) {
        log("monitor de config indisponivel: " + e.message);
    }

    let connect = (obj, sig, fn) => {
        try { signalIds.push({ obj: obj, id: obj.connect(sig, fn) }); }
        catch (e) { log("sinal " + sig + " indisponivel: " + e.message); }
    };
    if (Main.panelManager)
        connect(Main.panelManager, "panels-changed", refresh);
    if (Main.layoutManager)
        connect(Main.layoutManager, "monitors-changed", refresh);
    if (global.window_manager) {
        connect(global.window_manager, "size-change", refresh);
        connect(global.window_manager, "map", refresh);
        connect(global.window_manager, "minimize", refresh);
        connect(global.window_manager, "unminimize", refresh);
    }
    if (global.display)
        connect(global.display, "notify::focus-window", refresh);
    try {
        cinnamonSettings = new Gio.Settings({ schema_id: "org.cinnamon.theme" });
        connect(cinnamonSettings, "changed::name", () => {
            loadThemeConfig();
            rebuildAll();
        });
    } catch (e) {}

    // Watchdog: no inicio da sessao os paineis/tema podem nascer
    // depois da extensao, e outra extensao pode sobrescrever o
    // style do painel. Conferir a cada 3s e barato e se corrige
    // sozinho, sem precisar desativar/reativar.
    watchdogId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
        refresh();
        return GLib.SOURCE_CONTINUE;
    });
}

function disable() {
    if (watchdogId) {
        GLib.source_remove(watchdogId);
        watchdogId = 0;
    }
    for (let entry of signalIds) {
        try { entry.obj.disconnect(entry.id); } catch (e) {}
    }
    signalIds = [];
    if (themeMonitor) {
        try { themeMonitor.cancel(); } catch (e) {}
        themeMonitor = null;
    }
    if (configMonitor) {
        try { configMonitor.cancel(); } catch (e) {}
        configMonitor = null;
    }
    for (let actor of Array.from(panels.keys()))
        detach(actor);
    // Desativacao limpa (inclusive reinicio do Cinnamon): o
    // marcador so deve sobrar se o processo cair sem disable().
    clearCrashMarker();
    if (extSettings) {
        try { extSettings.finalize(); } catch (e) {}
        extSettings = null;
    }
}
