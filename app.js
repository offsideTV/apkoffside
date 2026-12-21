// ---------------------------------------------------------------
// OffsideTV – reproductor de canales
// ---------------------------------------------------------------
// Lista de canales: se lee siempre desde GitHub (ya no se usa el lista.json local).
const LISTA_REMOTA = "https://raw.githubusercontent.com/offsideTV/lista/refs/heads/main/lista.json";

async function leerLista() {
    const res = await fetch(LISTA_REMOTA, { cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    return res.json();
}
const PELICULAS_REMOTA = "https://raw.githubusercontent.com/offsideTV/lista/refs/heads/main/peliculas.json";
const PELICULAS_LOCAL = "peliculas.json"; // copia de respaldo si no hay conexión (opcional)
const BANNERS_REMOTA = "https://raw.githubusercontent.com/offsideTV/lista/refs/heads/main/banners.json";
const BANNERS_LOCAL = "banners.json"; // copia de respaldo si no hay conexión (opcional)
const SERIES_REMOTA = "https://raw.githubusercontent.com/offsideTV/lista/refs/heads/main/series.json";
const SERIES_LOCAL = "series.json"; // copia de respaldo si no hay conexión (opcional)
const SERIES_PROG_KEY = "directo:series-progreso"; // último capítulo y capítulos vistos por serie
const SERIES_SERVER_KEY = "directo:series-servidor"; // servidor/idioma que el usuario eligió la última vez
const MOVIES_PAGE = 36; // cuántas carátulas se dibujan por tanda (el catálogo es grande)
const FAV_KEY = "directo:favoritos";
const RECENTS_KEY = "directo:recientes";

// Detección de TV (Android TV, Fire TV, Samsung Tizen, LG webOS, etc.). También se fuerza con ?tv=1
const IS_TV =
    /Tizen|Web0S|webOS|SMART-TV|SmartTV|AFT[A-Z]|Android TV|GoogleTV|BRAVIA|HbbTV|NetCast|VIDAA|Roku|CrKey|; TV/i.test(navigator.userAgent) ||
    /[?&]tv=1/.test(location.search) ||
    // Muchas cajas Android TV no se identifican como TV: Android sin pantalla táctil = TV
    (/Android/i.test(navigator.userAgent) && navigator.maxTouchPoints === 0);
if (IS_TV) document.documentElement.classList.add("tv", "dpad");

const $ = (id) => document.getElementById(id);
const el = {
    video: $("video-player"),
    embed: $("embed-player"),
    frame: $("frame"),
    ovIdle: $("ov-idle"),
    ovLoading: $("ov-loading"),
    ovError: $("ov-error"),
    errorText: $("error-text"),
    btnRetry: $("btn-retry"),
    btnNext: $("btn-next"),
    infoLogo: $("info-logo"),
    infoName: $("info-name"),
    infoSub: $("info-sub"),
    btnFav: $("btn-fav"),
    btnPip: $("btn-pip"),
    options: $("options"),
    search: $("search"),
    clear: $("search-clear"),
    chips: $("chips"),
    count: $("count"),
    info: $("info"),
    strip: $("strip"),
    stripList: $("strip-list"),
    stripPrev: $("strip-prev"),
    stripNext: $("strip-next"),
    home: $("home-rows"),
    searchGrid: $("search-grid"),
    favsGrid: $("favs-grid"),
    views: { home: $("view-home"), favs: $("view-favs"), movies: $("view-movies"), series: $("view-series") },
    moviesBrowse: $("movies-browse"),
    moviesGrid: $("movies-grid"),
    moviesMore: $("movies-more"),
    moviesChips: $("movies-chips"),
    movieDetail: $("movie-detail"),
    seriesBrowse: $("series-browse"),
    seriesGrid: $("series-grid"),
    seriesMore: $("series-more"),
    seriesChips: $("series-chips"),
    serieDetail: $("serie-detail"),
    header: $("app-header"),
    watch: $("watch"),
    watchBack: $("watch-back"),
    bar: $("search-bar"),
    panel: $("search-panel"),
    searchScroll: $("search-scroll"),
    searchClose: $("search-close"),
    navs: Object.fromEntries(
        Object.entries({ home: "nav-home", movies: "nav-movies", series: "nav-series", search: "nav-search", favs: "nav-favs" })
            .map(([k, id]) => [k, $(id)])
            .filter(([, node]) => node) // Películas y Series ya no están en la barra: se abren desde los banners
    ),
};

const ctl = {
    bar: $("controls"),
    play: $("c-play"),
    mute: $("c-mute"),
    fs: $("c-fs"),
    seek: $("seek"),
    time: $("c-time"),
    live: $("c-live"),
};
const topBar = $("frame-top");
const HIDE = ["opacity-0", "pointer-events-none"];
let hideTimer = null;

const state = {
    channels: [],
    query: "",
    tab: "home", // "home" | "movies" | "series" | "favs"
    movies: [], // catálogo de películas (se carga la primera vez que se abre la pestaña)
    moviesReady: false,
    movieQuery: "", // texto del buscador mientras se está en Películas
    movieCat: "all", // categoría activa en Películas
    movie: null, // película abierta en el reproductor
    movieServer: 0,
    series: [], // catálogo de series (se carga la primera vez que se abre la pestaña)
    seriesReady: false,
    serieQuery: "", // texto del buscador mientras se está en Series
    serieCat: "all", // filtro activo en Series
    serie: null, // serie abierta
    serieNow: null, // capítulo que se está reproduciendo: { s: temporada, e: capítulo }
    serieSeason: 1, // temporada visible en la ficha
    watch: false, // pantalla de reproducción abierta
    banners: [], // banners del carrusel (banners.json)
    searchOpen: false, // panel de resultados abierto
    cat: "all", // categoría activa en el panel de búsqueda
    homeCat: "all", // categoría activa en Inicio
    recents: [],
    current: null,
    optionIndex: 0,
    mode: "none", // "video" | "embed" | "none"
    ready: false, // true cuando el video ya empezó a reproducir
    favs: new Set(),
};

let hls = null;
let shakaPlayer = null; // motor DASH (Shaka Player)
let loadTimer = null;
let session = 0; // evita que respuestas viejas pisen a la señal actual
let dashFallback = null; // si estamos con token fresco y falla al reproducir, acá guardamos la URL fija de respaldo


// ---------- Utilidades ----------
const store = {
    get(key, fallback) {
        try {
            const v = localStorage.getItem(key);
            return v ? JSON.parse(v) : fallback;
        } catch {
            return fallback;
        }
    },
    set(key, value) {
        try {
            localStorage.setItem(key, JSON.stringify(value));
        } catch {
            /* sin almacenamiento disponible */
        }
    },
};

function h(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
}

// Color propio de cada canal (tono según el nombre)
const hueOf = (s) => [...String(s || "")].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
const tint = (s) => `linear-gradient(145deg, hsl(${hueOf(s)} 50% 26%), hsl(${(hueOf(s) + 40) % 360} 55% 9%))`;

const fold = (s) =>
    String(s || "")
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .toLowerCase();

const initialsOf = (name) =>
    String(name || "?")
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((w) => w[0])
        .join("")
        .toUpperCase();

function starSVG(on, size = 20) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${on ? "#7aa2ff" : "none"}" stroke="${on ? "#7aa2ff" : "currentColor"}" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/></svg>`;
}

function logoNode(channel, sizeClass) {
    const box = h(
        "div",
        `${sizeClass} grid shrink-0 place-items-center overflow-hidden rounded-xl bg-ink-800 ring-1 ring-white/5`
    );
    const showInitials = () =>
        box.replaceChildren(h("span", "font-display text-xs text-brand-soft", initialsOf(channel.name)));

    if (channel.logo) {
        const img = h("img", "h-full w-full object-contain p-1.5");
        img.alt = "";
        img.loading = "lazy";
        img.referrerPolicy = "no-referrer";
        img.onerror = showInitials;
        img.src = channel.logo;
        box.append(img);
    } else {
        showInitials();
    }
    return box;
}

// ---------- Datos ----------
function normalizeChannel(c, i) {
    const options = (Array.isArray(c.options) ? c.options : [])
        .map((o, k) => ({
            label: o.name || o.title || `Opción ${k + 1}`,
            url: o.iframe || o.url || o.stream || o.streamUrl || o.m3u8 || o.mpd || "",
            keyId: o.keyId || c.keyId || "",
            key: o.key || c.key || "",
        }))
        .filter((o) => o.url);

    if (!options.length && c.streamUrl)
        options.push({ label: "Opción 1", url: c.streamUrl, keyId: c.keyId || "", key: c.key || "" });

    // Con más de una señal, los botones dicen "Reproductor 1", "Reproductor 2"… (no el nombre que venga en lista.json)
    if (options.length > 1) options.forEach((o, k) => (o.label = `Reproductor ${k + 1}`));

    const name = c.name || "Canal sin nombre";
    return {
        id: String(c.id ?? `${name}-${i}`),
        name,
        logo: c.logo || c.image || c.img || c.icon || "",
        category: c.category || c.group || c.country || "",
        options,
    };
}

async function cargarCanales() {
    try {
        const data = await leerLista();

        // Solo se muestran los canales con "show: true"
        state.channels = (data.channels || []).filter((c) => c.show).map(normalizeChannel);
        state.favs = new Set(store.get(FAV_KEY, []));

        state.recents = store.get(RECENTS_KEY, []);
        state.channels.forEach((c) => byId.set(c.id, c));

        el.count.textContent = `${state.channels.length} canales`;
        renderHome();
        cargarBanners();
        if (IS_TV) {
            const first = el.home.querySelector("button");
            if (first) first.focus({ preventScroll: true });
        }
    } catch (err) {
        console.error("Error al cargar el JSON:", err);
        showMessage(
            el.home,
            "No pudimos cargar la lista de canales. Revisá tu conexión e intentá de nuevo.",
            "Reintentar",
            cargarCanales
        );
    }
}

// ---------- Banners (banners.json) ----------
async function leerBanners() {
    const conTiempo = async (url) => {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 5000);
        try {
            const r = await fetch(url, { cache: "no-store", signal: ctl.signal });
            if (!r.ok) throw new Error("HTTP " + r.status);
            return await r.json();
        } finally {
            clearTimeout(t);
        }
    };
    try {
        return await conTiempo(BANNERS_REMOTA);
    } catch {
        return conTiempo(BANNERS_LOCAL);
    }
}

// Tipo de banner: canal (por defecto), película o serie
function kindOf(b) {
    const t = fold(b.type || b.tipo || (b.movie || b.pelicula ? "movie" : b.serie || b.series ? "series" : "channel"));
    return /pel|movie/.test(t) ? "movie" : /seri/.test(t) ? "series" : "channel";
}

function normalizeBanner(b) {
    const date = (v) => {
        const t = v ? Date.parse(v) : NaN;
        return Number.isNaN(t) ? null : t;
    };
    return {
        image: String(b.image || b.img || "").trim(),
        title: String(b.title || "").trim(),
        subtitle: String(b.subtitle || "").trim(),
        badge: String(b.badge || "En vivo").trim(),
        button: String(b.button || "Ver ahora").trim(),
        kind: kindOf(b),
        target: String(b.target ?? b.channel ?? b.canal ?? b.movie ?? b.pelicula ?? b.serie ?? b.series ?? "").trim(),
        option: Math.max(0, parseInt(b.option, 10) || 0),
        position: String(b.position || "center"),
        from: date(b.from),
        until: date(b.until),
    };
}

async function cargarBanners() {
    let list = [];
    try {
        const data = await leerBanners();
        list = (Array.isArray(data) ? data : data.banners || [])
            .filter((b) => b && b.show !== false)
            .map(normalizeBanner)
            .filter((b) => b.image && b.target);
    } catch (err) {
        console.warn("Sin banners:", err);
    }
    if (!list.length && !state.banners.length) return;
    state.banners = list;
    if (state.tab === "home" && state.channels.length) renderHome();
}

// Convierte los banners vigentes en slides del carrusel.
// Los de canal solo se muestran si el canal existe; películas y series se buscan al tocar (el catálogo carga bajo demanda).
function bannerSlides() {
    const now = Date.now();
    return state.banners
        .map((b) => {
            if ((b.from && now < b.from) || (b.until && now > b.until)) return null;
            let c = null;
            if (b.kind === "channel") {
                const key = fold(b.target);
                c = byId.get(b.target) || state.channels.find((x) => fold(x.name) === key);
                if (!c) return null;
            }
            return {
                kind: b.kind,
                target: b.target,
                c,
                name: c ? c.name : b.title || b.target,
                option: c ? Math.min(b.option, Math.max(0, c.options.length - 1)) : b.option,
                title: b.title,
                subtitle: b.subtitle,
                badge: b.badge,
                button: b.button,
                img: b.image,
                position: b.position,
                label: c ? c.name : b.kind === "movie" ? "Película" : "Serie",
            };
        })
        .filter(Boolean);
}

const waitFor = (fn, ms = 20000) =>
    new Promise((res) => {
        const t0 = Date.now();
        const iv = setInterval(() => {
            if (fn() || Date.now() - t0 > ms) {
                clearInterval(iv);
                res(fn());
            }
        }, 150);
    });

// Acción del botón del banner: abre el canal, la película o la serie
async function openBanner(s) {
    if (s.kind === "channel") {
        play(s.c, s.option);
        if (IS_TV) enterFs();
        return;
    }
    const movie = s.kind === "movie";
    setTab(movie ? "movies" : "series"); // carga el catálogo si todavía no se cargó
    if (!(await waitFor(() => (movie ? state.moviesReady : state.seriesReady)))) return;
    const list = movie ? state.movies : state.series;
    const key = fold(s.target);
    const titleOf = (x) => x.key || fold(x.title);
    const item =
        list.find((x) => x.id === s.target) ||
        list.find((x) => titleOf(x) === key) ||
        list.find((x) => titleOf(x).includes(key));
    if (!item) return; // no está en el catálogo: queda en la pestaña
    if (movie) openMovie(item, Math.min(s.option, Math.max(0, item.servers.length - 1)));
    else openSerie(item);
}

const channelSlide = (c) => ({
    kind: "channel",
    target: c.id,
    name: c.name,
    c,
    option: 0,
    title: c.name,
    subtitle: c.category ? c.category + " • Señal en vivo" : "Señal en vivo",
    badge: "En vivo",
    button: "Ver en vivo",
    img: "",
    position: "center",
    label: c.category || "",
});

// ---------- Pantallas, tarjetas y filtros ----------
const byId = new Map();
let rowList = []; // tarjetas en pantalla: { id, view, tile, badge, star }

function dropRows(view) {
    rowList = rowList.filter((r) => r.view !== view);
}

function showMessage(container, text, actionLabel, action) {
    const box = h("div", "col-span-full flex flex-col items-center gap-3 px-6 py-14 text-center");
    box.append(h("p", "max-w-xs text-sm text-muted", text));
    if (actionLabel) {
        const b = h("button", "h-11 rounded-full bg-brand px-5 text-sm font-semibold text-white active:scale-95", actionLabel);
        b.onclick = action;
        box.append(b);
    }
    container.replaceChildren(box);
}

function applyActive(row, active) {
    row.tile.classList.toggle("ring-2", active);
    row.tile.classList.toggle("ring-brand", active);
    row.tile.classList.toggle("ring-1", !active);
    row.tile.classList.toggle("ring-white/5", !active);
    row.badge.classList.toggle("hidden", !active);
    row.badge.classList.toggle("flex", active);
}

function refreshActive() {
    const cur = state.current && state.current.id;
    rowList.forEach((r) => applyActive(r, r.id === cur));
}

function buildCard(c, view, inRow) {
    const strip = view === "strip";
    const wrap = h(
        "div",
        inRow
            ? strip
                ? "relative w-[38vw] max-w-[160px] shrink-0 snap-start sm:w-40"
                : "relative w-[58vw] max-w-[220px] shrink-0 snap-start sm:w-56"
            : "relative min-w-0"
    );
    const btn = h("button", "block w-full text-left transition-transform active:scale-[.97]");

    // La tarjeta completa (imagen + texto) es la que se resalta cuando está en vivo
    const tile = h(
        "div",
        "group relative w-full overflow-hidden rounded-2xl bg-ink-900/80 ring-1 ring-white/5 shadow-[0_10px_26px_-14px_rgba(0,0,0,.95)] transition hover:ring-white/15"
    );
    const media = h("div", "relative aspect-[16/10] w-full overflow-hidden");
    media.style.background = tint(c.name);
    const art = h("div", "absolute inset-0 flex items-center justify-center p-[11%] transition duration-500 group-hover:scale-105");
    const showInitials = () =>
        art.replaceChildren(h("span", "font-display text-2xl font-bold text-brand-soft", initialsOf(c.name)));
    if (c.logo) {
        const img = h("img", "h-full w-full object-contain drop-shadow-[0_4px_10px_rgba(0,0,0,.35)]");
        img.alt = "";
        img.loading = "lazy";
        img.referrerPolicy = "no-referrer";
        img.onerror = showInitials;
        img.src = c.logo;
        art.append(img);
    } else {
        showInitials();
    }
    const shade = h("div", "pointer-events-none absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-black/25");

    // Etiqueta superior: punto rojo en vivo + categoría
    const tag = h(
        "span",
        "absolute left-2 top-2 flex max-w-[70%] items-center gap-1.5 rounded-md bg-black/65 px-2 py-0.5 text-[10px] font-extrabold text-white backdrop-blur-md"
    );
    tag.append(h("span", "live-dot size-1.5 shrink-0 rounded-full bg-red-500 shadow-[0_0_6px_#ef4444]"));
    if (c.category && !strip) tag.append(h("span", "truncate", c.category));

    const badge = h(
        "span",
        "absolute bottom-2 left-2 hidden items-center gap-1.5 rounded-full bg-black/70 px-2 py-1 text-[11px] font-bold text-white"
    );
    const eq = h("span", "eq");
    eq.setAttribute("aria-hidden", "true");
    eq.append(h("i"), h("i"), h("i"));
    badge.append(eq, h("span", null, "En vivo"));
    media.append(art, shade, tag, badge);

    const body = h("div", strip ? "px-2.5 py-2" : "px-3 py-2.5");
    body.append(h("p", (strip ? "text-[13px]" : "text-sm") + " truncate font-bold leading-tight text-white", c.name));
    if (!strip) body.append(h("p", "mt-0.5 truncate text-[11px] font-medium text-zinc-400", c.category || "Canal en vivo"));
    tile.append(media, body);

    btn.append(tile);
    btn.onclick = () => {
        if (view === "strip") stripNav = true; // cambio desde la tira: no la reordenamos
        play(c, 0);
        if (IS_TV && view !== "strip") enterFs();
    };

    const on = state.favs.has(c.id);
    const star = h(
        "button",
        "fav-star absolute right-1.5 top-1.5 grid size-8 place-items-center rounded-full bg-black/55 text-white backdrop-blur"
    );
    star.innerHTML = starSVG(on, 16);
    star.setAttribute("aria-label", `Favorito: ${c.name}`);
    star.setAttribute("aria-pressed", String(on));
    star.onclick = (e) => {
        e.stopPropagation();
        toggleFav(c);
    };

    wrap.append(btn, star);
    const row = { id: c.id, view, tile, badge, star, wrap };
    rowList.push(row);
    applyActive(row, !!state.current && state.current.id === c.id);
    return wrap;
}

function sectionHead(title, aside, extra = "") {
    const head = h("div", "mb-3 flex items-center justify-between px-4 " + extra);
    const t = h("h2", "flex items-center gap-1.5 font-display text-lg font-bold tracking-tight text-white", title);
    t.insertAdjacentHTML(
        "beforeend",
        '<svg class="size-4 text-zinc-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>'
    );
    head.append(t);
    if (aside) head.append(h("span", "text-[11px] font-semibold text-brand-soft", aside));
    return head;
}

function buildSection(title, list, view, aside) {
    const sec = h("section", "min-w-0");
    sec.append(sectionHead(title, aside));
    const scroller = h("div", "no-scrollbar flex snap-x gap-3.5 overflow-x-auto px-4 pb-2 scroll-px-4");
    list.forEach((c) => scroller.append(buildCard(c, view, true)));
    sec.append(scroller);
    return sec;
}

function buildGrid(container, list, view) {
    const frag = document.createDocumentFragment();
    list.forEach((c, i) => {
        const n = buildCard(c, view, false);
        n.classList.add("rise");
        n.style.setProperty("--i", Math.min(i, 14));
        frag.append(n);
    });
    container.replaceChildren(frag);
}

// Carrusel destacado: banners (banners.json) o, si no hay, los primeros canales
let heroTimer = null;
let heroSync = () => {};
function buildHero(list) {
    let idx = 0;
    const box = h("div", "hero-card rise relative mx-4 h-[360px] overflow-hidden rounded-[26px] sm:h-[420px] lg:mx-1");
    const bg = h("div", "absolute inset-0 transition-opacity duration-500");
    const pic = h("img", "absolute inset-0 hidden h-full w-full object-cover");
    pic.alt = "";
    pic.referrerPolicy = "no-referrer";
    const glow = h("div", "absolute inset-0 bg-[radial-gradient(60%_50%_at_50%_32%,rgba(255,255,255,.14),transparent_70%)]");
    const logoBox = h("div", "absolute left-1/2 top-[34%] -translate-x-1/2 -translate-y-1/2 transition-all duration-500");
    const shade = h("div", "absolute inset-0 bg-gradient-to-t from-[#050608] via-[#050608]/45 to-black/10");

    const live = h("div", "absolute left-4 top-4 flex items-center gap-2 rounded-full glass-light px-3 py-1");
    const badgeTxt = h("span", "text-[11px] font-bold uppercase tracking-wider text-white");
    live.append(h("span", "live-dot size-2 rounded-full bg-red-500 shadow-[0_0_8px_#ef4444]"), badgeTxt);
    const cat = h("div", "absolute right-4 top-4 max-w-[45%] truncate rounded-lg border border-white/10 bg-black/50 px-2.5 py-1 text-xs font-extrabold tracking-tight text-white backdrop-blur-md");

    const content = h("div", "absolute inset-x-0 bottom-0 flex flex-col items-center p-5 text-center");
    const title = h("h2", "max-w-full truncate font-display text-2xl font-extrabold leading-tight tracking-tight text-white drop-shadow-md");
    const sub = h("p", "mt-1.5 max-w-full truncate text-xs font-medium tracking-wide text-zinc-300");
    const actions = h("div", "mt-4 flex w-full items-center justify-center gap-2.5");
    const play_ = h(
        "button",
        "flex max-w-[220px] flex-1 items-center justify-center gap-2 rounded-2xl bg-white px-5 py-3 text-sm font-bold text-ink-950 shadow-lg shadow-white/10 transition hover:bg-zinc-200 active:scale-95"
    );
    const favB = h("button", "grid size-11 place-items-center rounded-2xl glass-light text-white transition hover:bg-white/20 active:scale-95");
    const dots = h("div", "mt-4 flex items-center justify-center gap-1.5");
    actions.append(play_, favB);
    content.append(title, sub, actions, dots);
    box.append(bg, pic, glow, logoBox, shade, live, cat, content);

    const cur = () => list[idx];
    const renderFavBtn = () => {
        if (!cur().c) return;
        const on = state.favs.has(cur().c.id);
        favB.innerHTML = starSVG(on, 20);
        favB.setAttribute("aria-pressed", String(on));
        favB.setAttribute("aria-label", on ? "Quitar de favoritos" : "Agregar a favoritos");
    };
    const paint = () => {
        const s = cur();
        bg.style.background = tint(s.name);
        favB.classList.toggle("hidden", !s.c);
        pic.onerror = () => {
            pic.classList.add("hidden");
            logoBox.classList.remove("hidden");
            glow.classList.remove("hidden");
        };
        if (s.img) {
            pic.style.objectPosition = s.position;
            pic.src = s.img;
            pic.classList.remove("hidden");
            logoBox.classList.add("hidden");
            glow.classList.add("hidden");
        } else {
            pic.classList.add("hidden");
            logoBox.classList.remove("hidden");
            glow.classList.remove("hidden");
        }
        logoBox.replaceChildren(logoNode(s.c || { name: s.name, logo: "" }, "size-28 !rounded-3xl sm:size-32"));
        badgeTxt.textContent = s.badge;
        cat.textContent = s.label;
        cat.classList.toggle("hidden", !s.label);
        title.textContent = s.title;
        title.classList.toggle("hidden", !s.title);
        sub.textContent = s.subtitle;
        sub.classList.toggle("hidden", !s.subtitle);
        play_.innerHTML =
            '<svg class="size-4 fill-current" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.14v13.72a1 1 0 0 0 1.5.86l11-6.86a1 1 0 0 0 0-1.72l-11-6.86A1 1 0 0 0 8 5.14z"/></svg>';
        play_.append(document.createTextNode(s.button));
        dots.replaceChildren(
            ...list.map((_, i) => {
                const d = h("button", "h-1.5 rounded-full transition-all duration-300 " + (i === idx ? "w-6 bg-white" : "w-1.5 bg-white/35"));
                d.setAttribute("aria-label", `Destacado ${i + 1}`);
                d.onclick = () => go(i);
                return d;
            })
        );
        renderFavBtn();
    };
    const go = (i) => {
        idx = (i + list.length) % list.length;
        bg.style.opacity = "0.4";
        setTimeout(() => {
            paint();
            bg.style.opacity = "1";
        }, 120);
        restart();
    };
    const restart = () => {
        clearInterval(heroTimer);
        if (!IS_TV && list.length > 1)
            heroTimer = setInterval(() => {
                if (!box.isConnected) return clearInterval(heroTimer);
                go(idx + 1);
            }, 6500);
    };

    play_.onclick = () => {
        openBanner(cur());
    };
    favB.onclick = () => cur().c && toggleFav(cur().c);
    heroSync = () => box.isConnected && renderFavBtn();

    // Deslizar para cambiar
    let x0 = null;
    box.addEventListener("touchstart", (e) => (x0 = e.touches[0].clientX), { passive: true });
    box.addEventListener("touchend", (e) => {
        if (x0 == null) return;
        const dx = e.changedTouches[0].clientX - x0;
        x0 = null;
        if (Math.abs(dx) > 40) go(idx + (dx < 0 ? 1 : -1));
    });

    paint();
    restart();
    return box;
}

// Inicio: categorías arriba (a la izquierda en TV) y una grilla vertical
function renderHome() {
    dropRows("home");
    if (!state.channels.length) {
        showMessage(el.home, "No hay canales disponibles por ahora.");
        return;
    }
    const all = state.homeCat === "all";
    const hr = new Date().getHours();
    $("home-greet").textContent = hr < 6 || hr >= 20 ? "Buenas noches" : hr < 13 ? "Buen día" : "Buenas tardes";
    $("home-date").textContent = new Date().toLocaleDateString("es", { weekday: "long", day: "numeric", month: "long" });
    const frag = document.createDocumentFragment();
    if (all) {
        const slides = bannerSlides();
        frag.append(buildHero(slides.length ? slides : state.channels.slice(0, 6).map(channelSlide)));
        const recents = state.recents.map((id) => byId.get(id)).filter(Boolean);
        if (recents.length) frag.append(buildSection("Seguir viendo", recents, "home", "Reciente"));
        const favs = state.channels.filter((c) => state.favs.has(c.id));
        if (favs.length) frag.append(buildSection("Tus favoritos", favs, "home", "★ Guardados"));
    }
    const list = state.channels.filter((c) => all || c.category === state.homeCat);
    const grid = h("div", "grid grid-cols-2 gap-x-3 gap-y-5 px-4 sm:grid-cols-3 md:grid-cols-4 lg:px-1");
    buildGrid(grid, list, "home");
    const sec = h("section", "min-w-0");
    sec.append(sectionHead(all ? "Canales en vivo" : state.homeCat, `${list.length} · 24/7 HD`, "lg:px-1"), grid);
    frag.append(sec);
    el.home.replaceChildren(frag);
}

// Buscar: categorías + grilla
function renderChips(box = el.chips, key = "cat", after = renderSearch) {
    const cats = [...new Set(state.channels.map((c) => c.category).filter(Boolean))].sort((a, b) =>
        a.localeCompare(b, "es")
    );
    const defs = [{ id: "all", label: "Todos" }, ...cats.map((c) => ({ id: c, label: c }))];

    box.replaceChildren(
        ...defs.map((d) => {
            const on = state[key] === d.id;
            const b = h(
                "button",
                "h-8 shrink-0 whitespace-nowrap rounded-full px-4 text-xs font-semibold transition-colors active:scale-95 sm:h-9 sm:text-[13px] " +
                    (on
                        ? "bg-white text-ink-950 shadow-sm"
                        : "bg-white/[0.06] text-zinc-300 hover:bg-white/10"),
                d.label
            );
            b.setAttribute("aria-pressed", String(on));
            b.onclick = () => {
                state[key] = d.id;
                renderChips(box, key, after);
                after();
                if (IS_TV) {
                    // el foco vuelve a la categoría elegida
                    const nb = [...box.children].find((x) => x.getAttribute("aria-pressed") === "true");
                    if (nb) nb.focus({ preventScroll: true });
                }
            };
            return b;
        })
    );
}

function renderSearch() {
    dropRows("search");
    const q = fold(state.query.trim());
    const items = state.channels.filter(
        (c) =>
            (state.cat === "all" || c.category === state.cat) &&
            (!q || fold(c.name).includes(q) || fold(c.category).includes(q))
    );
    if (!items.length) {
        showMessage(
            el.searchGrid,
            q
                ? `No hay canales que coincidan con “${state.query.trim()}”. Probá con otro nombre.`
                : "No hay canales en esta categoría."
        );
        return;
    }
    buildGrid(el.searchGrid, items, "search");
    el.searchScroll.scrollTop = 0;
}

// Favoritos
function renderFavs() {
    dropRows("favs");
    const items = state.channels.filter((c) => state.favs.has(c.id));
    if (!items.length) {
        showMessage(el.favsGrid, "Todavía no tenés favoritos. Tocá la estrella de un canal para guardarlo acá.");
        return;
    }
    buildGrid(el.favsGrid, items, "favs");
}

// Más canales: tira horizontal bajo el reproductor para cambiar rápido.
// Muestra primero los de la misma categoría y después el resto.
let stripCat = null;
let stripList = [];
let stripShown = false;
let stripNav = false;

function renderStrip() {
    const cur = state.current;
    if (!cur) return;
    el.strip.classList.remove("hidden");

    const cat = cur.category || "";
    if (!stripNav && stripCat !== cat) {
        stripCat = cat;
        stripList = [
            ...state.channels.filter((x) => (x.category || "") === cat),
            ...state.channels.filter((x) => (x.category || "") !== cat),
        ];
        dropRows("strip");
        const frag = document.createDocumentFragment();
        stripList.forEach((x) => frag.append(buildCard(x, "strip", true)));
        el.stripList.replaceChildren(frag);
        stripShown = false;
    }

    // Centra el canal actual en la tira
    const row = rowList.find((r) => r.view === "strip" && r.id === cur.id);
    if (row) {
        const box = el.stripList;
        const left = Math.max(0, row.wrap.offsetLeft - (box.clientWidth - row.wrap.offsetWidth) / 2);
        if (box.scrollTo) box.scrollTo({ left, behavior: stripShown ? "smooth" : "auto" });
        else box.scrollLeft = left;
        stripShown = true;
    }
    stripNav = false;
}

// Canal anterior / siguiente (da la vuelta al llegar al final)
function zap(step) {
    if (!state.current || !stripList.length) return;
    const i = stripList.findIndex((x) => x.id === state.current.id);
    const next = stripList[(i + step + stripList.length) % stripList.length];
    if (next) {
        stripNav = true;
        play(next, 0);
    }
}
el.stripPrev.onclick = () => zap(-1);
el.stripNext.onclick = () => zap(1);

// ---------- Películas ----------
const isUrl = (u) => /^https?:\/\//i.test(String(u || "").trim());
// El JSON trae placeholders ("No disponible", "...") que no queremos mostrar
const clean = (v) => {
    const t = String(v ?? "").trim();
    return /^(no disponible|n\/a|\.*)$/i.test(t) ? "" : t;
};

function normalizeMovie(m, i) {
    const raw = m.streamUrls;
    const entries = Array.isArray(raw)
        ? raw.map((u, k) => [`Servidor ${k + 1}`, u])
        : raw && typeof raw === "object"
          ? Object.entries(raw)
          : [];
    const title = m.title || m.name || "Sin título";
    // A veces viene basura pegada a la categoría ("TerrorActores: ...")
    let category = String(m.category || "").split("Actores:")[0].trim();
    if (category === "Película") category = ""; // genérica: no aporta como filtro
    const cast = (Array.isArray(m.cast) ? m.cast.slice(0, 6).join(", ") : String(m.cast || "")).slice(0, 180);
    return {
        id: String(m.id ?? `${title}-${i}`),
        title,
        image: m.image || m.poster || m.img || "",
        year: m.year || m.anio || "",
        category,
        rating: Number(m.rating) > 0 ? String(m.rating) : "",
        duration: clean(m.duration),
        description: clean(m.description),
        director: clean(m.director),
        cast: clean(cast),
        servers: entries.map(([label, url]) => ({ label, url: String(url || "").trim() })).filter((s) => isUrl(s.url)),
        key: fold(title), // precalculado: el buscador filtra miles de títulos sin esfuerzo
    };
}

// Normaliza, descarta lo que no tiene enlaces válidos y junta las repetidas (mismo id) sumando sus servidores
function buildCatalog(list) {
    const byId = new Map();
    list.forEach((raw, i) => {
        const m = normalizeMovie(raw, i);
        if (!m.servers.length) return;
        const prev = byId.get(m.id);
        if (!prev) {
            byId.set(m.id, m);
            return;
        }
        const have = new Set(prev.servers.map((s) => s.label));
        let added = false;
        m.servers.forEach((s) => {
            if (!have.has(s.label)) {
                prev.servers.push(s);
                added = true;
            }
        });
        if (added) prev.servers.sort((a, b) => a.label.localeCompare(b.label, "es", { numeric: true }));
    });
    return [...byId.values()];
}

async function leerCatalogo(remota, local) {
    try {
        const r = await fetch(remota);
        if (r.ok) return await r.json();
    } catch {
        /* sin conexión: probamos con la copia local */
    }
    const res = await fetch(local);
    if (!res.ok) throw new Error("HTTP " + res.status);
    return res.json();
}
const leerPeliculas = () => leerCatalogo(PELICULAS_REMOTA, PELICULAS_LOCAL);

let moviesLoading = false;
async function cargarPeliculas() {
    if (state.moviesReady || moviesLoading) return;
    moviesLoading = true;
    // Esqueleto mientras se lee el JSON
    const sk = document.createDocumentFragment();
    sk.append(h("p", "col-span-full text-center text-xs text-muted", "Cargando catálogo… la primera vez puede tardar unos segundos."));
    for (let i = 0; i < 9; i++) sk.append(h("div", "aspect-[2/3] w-full animate-pulse rounded-2xl bg-ink-800"));
    el.moviesGrid.replaceChildren(sk);
    el.moviesMore.classList.add("hidden");
    try {
        const data = await leerPeliculas();
        const list = Array.isArray(data) ? data : data.movies || data.peliculas || data.items || [];
        state.movies = buildCatalog(list);
        state.moviesReady = true;
    } catch (err) {
        console.error("Error al cargar películas:", err);
        showMessage(el.moviesGrid, "No pudimos cargar las películas. Revisá tu conexión e intentá de nuevo.", "Reintentar", cargarPeliculas);
        return;
    } finally {
        moviesLoading = false;
    }
    updateCount();
    renderMovieChips();
    renderMovies();
}

// Categorías (solo las que tienen suficientes películas)
function renderMovieChips() {
    const count = new Map();
    state.movies.forEach((m) => m.category && count.set(m.category, (count.get(m.category) || 0) + 1));
    const cats = [...count].filter(([, n]) => n >= 50).sort((a, b) => b[1] - a[1]).map(([c]) => c);
    const defs = [{ id: "all", label: "Todas" }, ...cats.map((c) => ({ id: c, label: c }))];
    el.moviesChips.replaceChildren(
        ...defs.map((d) => {
            const on = state.movieCat === d.id;
            const b = h(
                "button",
                "h-9 shrink-0 rounded-full px-4 text-[13px] font-semibold transition-colors active:scale-95 " +
                    (on ? "bg-white text-ink-950 shadow-sm" : "bg-white/[0.06] text-zinc-300 hover:bg-white/10"),
                d.label
            );
            b.setAttribute("aria-pressed", String(on));
            b.onclick = () => {
                state.movieCat = d.id;
                renderMovieChips();
                renderMovies();
            };
            return b;
        })
    );
}

let movieList = []; // resultado del filtro actual
let movieShown = 0; // cuántas ya están dibujadas

function buildMovieCard(m) {
    const btn = h("button", "block w-full min-w-0 text-left transition-transform active:scale-[.97]");
    const tile = h(
        "div",
        "relative aspect-[2/3] w-full overflow-hidden rounded-2xl ring-1 ring-white/5 shadow-[0_10px_26px_-14px_rgba(0,0,0,.95)]"
    );
    tile.style.background = tint(m.title);
    // Sin carátula (o si falla): mostramos el título sobre el color propio
    const showTitle = () =>
        tile.replaceChildren(
            h("span", "absolute inset-0 grid place-items-center p-3 text-center font-display text-sm font-bold text-brand-soft", m.title)
        );
    if (m.image) {
        const img = h("img", "h-full w-full object-cover");
        img.alt = "";
        img.loading = "lazy";
        img.decoding = "async";
        img.referrerPolicy = "no-referrer";
        img.onerror = showTitle;
        img.src = m.image;
        tile.append(img);
    } else {
        showTitle();
    }
    btn.append(tile, h("p", "mt-2 line-clamp-2 text-[13px] font-semibold leading-tight", m.title));
    if (m.year) btn.append(h("p", "text-xs text-muted", String(m.year)));
    btn.onclick = () => openMovie(m);
    return btn;
}

// Dibuja la siguiente tanda de carátulas
function moreMovies() {
    const next = movieList.slice(movieShown, movieShown + MOVIES_PAGE);
    const frag = document.createDocumentFragment();
    next.forEach((m, i) => {
        const n = buildMovieCard(m);
        n.classList.add("rise");
        n.style.setProperty("--i", Math.min(i, 14));
        frag.append(n);
    });
    el.moviesGrid.append(frag);
    movieShown += next.length;
    el.moviesMore.classList.toggle("hidden", movieShown >= movieList.length);
}

function renderMovies() {
    if (!state.moviesReady) return;
    const q = fold(state.movieQuery.trim());
    const cat = state.movieCat;
    movieList =
        q || cat !== "all"
            ? state.movies.filter((m) => (cat === "all" || m.category === cat) && (!q || m.key.includes(q)))
            : state.movies;
    movieShown = 0;
    if (!movieList.length) {
        el.moviesMore.classList.add("hidden");
        showMessage(
            el.moviesGrid,
            q ? `No hay películas que coincidan con “${state.movieQuery.trim()}”. Probá con otro título.` : "No hay películas disponibles por ahora."
        );
        return;
    }
    el.moviesGrid.replaceChildren();
    moreMovies();
}

// Carga automática al acercarse al final de la grilla (el botón "Ver más" queda de respaldo)
el.moviesMore.onclick = moreMovies;
if ("IntersectionObserver" in window)
    new IntersectionObserver(
        ([e]) => {
            if (e.isIntersecting) moreMovies();
        },
        { rootMargin: "600px 0px" }
    ).observe(el.moviesMore);

// Reproductor de película: iframe aislado + selector de servidor
let movieScrollY = 0;
const SANDBOX_OFF_KEY = "directo:sinsandbox"; // servidores que exigen no usar sandbox
const MOVIE_SHIELD_TAPS = 2; // toques que absorbe el escudo en servidores sin protección (0 = sin escudo)
const sandboxOff = new Set(store.get(SANDBOX_OFF_KEY, []));
const hostOf = (u) => {
    try {
        return new URL(u, location.href).hostname;
    } catch {
        return "";
    }
};

// Capa sobre el video que absorbe los primeros toques (los anuncios se disparan con ellos)
function buildMovieShield() {
    let left = MOVIE_SHIELD_TAPS;
    const shield = h(
        "button",
        "absolute inset-0 z-10 grid place-items-center bg-black/60 px-6 text-center text-sm font-semibold text-zinc-100"
    );
    const txt = h("span", null, `Tocá ${left} veces para activar el reproductor`);
    shield.append(txt);
    shield.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        left--;
        if (left <= 0) shield.remove();
        else txt.textContent = left === 1 ? "Una vez más" : `Tocá ${left} veces`;
    };
    return shield;
}

// ---------- Piezas compartidas por Películas y Series ----------
function buildBackButton(onClick) {
    const back = h(
        "button",
        "mb-3 flex h-10 items-center gap-1 rounded-full bg-ink-800 pl-2.5 pr-4 text-sm font-semibold text-zinc-100 ring-1 ring-white/10 active:scale-95"
    );
    back.innerHTML =
        '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg>';
    back.append(h("span", null, "Volver"));
    back.onclick = onClick;
    return back;
}

// Caja 16:9 con el iframe del servidor, spinner de carga y escudo anti-publicidad
function buildEmbed(url, title) {
    const box = h("div", "relative aspect-video w-full overflow-hidden rounded-2xl bg-black ring-1 ring-white/10");
    const spin = h("div", "absolute inset-0 grid place-items-center bg-black");
    const ring = h("div", "size-10 animate-spin rounded-full border-[3px] border-brand/25 border-t-brand-soft");
    ring.setAttribute("role", "status");
    ring.setAttribute("aria-label", "Cargando");
    spin.append(ring);

    const frame = document.createElement("iframe");
    frame.className = "absolute inset-0 h-full w-full bg-black";
    // Con sandbox la página embebida no puede abrir pestañas ni redirigir la app. Algunos servidores lo
    // detectan y muestran "Sandboxed embed is not allowed!": para esos se desactiva a mano (y se recuerda).
    const host = hostOf(url);
    const unprotected = sandboxOff.has(host);
    if (!unprotected) frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-presentation");
    frame.setAttribute("allow", "autoplay; fullscreen; picture-in-picture; encrypted-media");
    frame.setAttribute("allowfullscreen", "");
    // Sin referrerpolicy: se envía el origen de la app (como en una web normal). Con "no-referrer" varios
    // proveedores desconfían de la carga y activan los anuncios.
    frame.title = title;
    let shown = false;
    const ready = () => {
        if (shown) return;
        shown = true;
        spin.remove();
        if (unprotected && MOVIE_SHIELD_TAPS > 0) box.append(buildMovieShield());
    };
    frame.onload = ready;
    setTimeout(ready, 12000);
    frame.src = url;
    box.append(frame, spin);
    return { box, host, unprotected };
}

// Fila de botones para elegir servidor/idioma
function buildServerChips(servers, active, onPick) {
    const opts = h("div", "no-scrollbar flex gap-2 overflow-x-auto");
    opts.setAttribute("role", "group");
    opts.setAttribute("aria-label", "Servidores");
    servers.forEach((sv, i) => {
        const on = i === active;
        const b = h(
            "button",
            "h-10 shrink-0 rounded-full px-4 text-sm font-semibold transition-colors active:scale-95 " +
                (on ? "bg-white text-ink-950 shadow-sm" : "bg-white/[0.06] text-zinc-300 hover:bg-white/10"),
            sv.label
        );
        b.setAttribute("aria-pressed", String(on));
        b.onclick = () => onPick(i);
        opts.append(b);
    });
    return opts;
}

// Botón para desactivar/reactivar el sandbox del servidor actual (se recuerda por host)
function buildProtectionNodes(host, unprotected, reopen) {
    if (!host) return [];
    const prot = h(
        "button",
        "self-start rounded-full bg-white/10 px-4 py-2 text-left text-xs font-semibold text-zinc-300 active:scale-95",
        unprotected ? "Reactivar protección anti-ventanas" : "¿Dice “Sandboxed embed is not allowed”? Desactivar protección"
    );
    prot.onclick = () => {
        if (unprotected) sandboxOff.delete(host);
        else sandboxOff.add(host);
        store.set(SANDBOX_OFF_KEY, [...sandboxOff]);
        reopen();
    };
    const nodes = [prot];
    if (unprotected)
        nodes.push(
            h(
                "p",
                "text-xs text-muted",
                "Protección desactivada para este servidor: puede abrir pestañas con publicidad. Un navegador con bloqueador de anuncios (Brave, o uBlock Origin) lo evita."
            )
        );
    return nodes;
}

const SERVER_HINT = "Si no carga o no tiene audio en español, probá con otro servidor.";

function openMovie(m, serverIndex = 0) {
    if (!state.movie) movieScrollY = window.scrollY; // para volver al mismo lugar de la grilla
    state.movie = m;
    state.movieServer = serverIndex;
    el.moviesBrowse.classList.add("hidden");
    el.movieDetail.classList.remove("hidden");

    const back = buildBackButton(closeMovie);
    const { box, host, unprotected } = buildEmbed(m.servers[serverIndex].url, m.title);

    const info = h("div", "flex flex-col gap-3 pt-4");
    info.append(h("h1", "font-display text-lg font-semibold leading-tight", m.title));
    const meta = [m.year, m.duration, m.rating && `★ ${m.rating}`, m.category].filter(Boolean).join(" · ");
    if (meta) info.append(h("p", "-mt-2 text-sm text-muted", meta));

    if (m.servers.length > 1)
        info.append(buildServerChips(m.servers, serverIndex, (i) => openMovie(m, i)), h("p", "text-xs text-muted", SERVER_HINT));
    info.append(...buildProtectionNodes(host, unprotected, () => openMovie(m, serverIndex)));

    if (m.description) info.append(h("p", "text-sm leading-relaxed text-zinc-400", m.description));
    [["Director", m.director], ["Reparto", m.cast]].forEach(([k, v]) => {
        if (!v) return;
        const p = h("p", "text-xs text-muted");
        p.append(h("span", "font-semibold text-zinc-300", k + ": "), v);
        info.append(p);
    });

    el.movieDetail.replaceChildren(back, box, info);
    window.scrollTo(0, 0);
    if (IS_TV) back.focus({ preventScroll: true });
}

// Cierra el reproductor (destruir el iframe corta el audio) y vuelve a la grilla
function closeMovie() {
    if (!state.movie) return;
    state.movie = null;
    el.movieDetail.replaceChildren();
    el.movieDetail.classList.add("hidden");
    el.moviesBrowse.classList.remove("hidden");
    window.scrollTo(0, movieScrollY);
}

// ---------- Series ----------
const prettyLang = (l) => l.charAt(0) + l.slice(1).toLowerCase(); // "LATINO" → "Latino"

function normalizeSerie(raw, i) {
    let title = String(raw.titulo || raw.title || raw.name || "Sin título").trim();
    const y = Number(raw["año"] ?? raw.anio ?? raw.year);
    const yearOk = y >= 1900 && y <= 2100;
    // Cuando el año viene mal, el scraper dejó un número pegado al título ("One Piece 111110")
    if (!yearOk) title = title.replace(/\s+\d{4,}$/, "");

    const langs = new Set();
    const seasons = (Array.isArray(raw.temporadas) ? raw.temporadas : [])
        .map((t, ti) => ({
            n: Number(t.season) || ti + 1,
            episodes: (Array.isArray(t.episodes) ? t.episodes : [])
                .map((e, ei) => {
                    const urls = e.streamUrls && typeof e.streamUrls === "object" ? e.streamUrls : {};
                    const servers = Object.entries(urls)
                        .map(([label, url]) => ({ label, url: String(url || "").trim() }))
                        .filter((x) => isUrl(x.url));
                    servers.forEach((x) => {
                        const l = (x.label.split(" - ")[1] || "").trim();
                        if (l && l !== "OTRO") langs.add(l); // "OTRO" = sin idioma clasificado: sirve de servidor, no de filtro
                    });
                    // Los títulos de capítulo vienen como "Serie1x3" (sin nombre real): usamos solo el número
                    return { n: Number(e.episode) || ei + 1, servers };
                })
                .filter((e) => e.servers.length),
        }))
        .filter((t) => t.episodes.length);

    const synopsis = String(raw.sinopsis || raw.descripcion || "").trim();
    return {
        // El id solo no alcanza: hay series distintas que comparten id
        id: `${raw.id ?? `serie-${i}`}|${fold(title)}`,
        title,
        year: yearOk ? String(y) : "",
        rating: Number(raw.rating) > 0 ? String(raw.rating) : "",
        image: raw.imagen || raw.image || raw.poster || "",
        genres: (Array.isArray(raw.generos) ? raw.generos : []).filter((g) => g && g !== "Serie"), // "Serie" es genérico
        description: /^serie:/i.test(synopsis) ? "" : clean(synopsis), // "Serie: Nombre" es un relleno
        langs: [...langs],
        seasons,
        totalEps: 0,
        key: fold(title),
    };
}

// Normaliza, descarta lo que no tiene capítulos con enlace y junta las repetidas (misma serie dos veces)
function buildSeriesCatalog(list) {
    const byId = new Map();
    list.forEach((raw, i) => {
        const sr = normalizeSerie(raw, i);
        if (!sr.seasons.length) return;
        const prev = byId.get(sr.id);
        if (!prev) {
            byId.set(sr.id, sr);
            return;
        }
        sr.seasons.forEach((t) => {
            const pt = prev.seasons.find((x) => x.n === t.n);
            if (!pt) prev.seasons.push(t);
            else t.episodes.forEach((e) => !pt.episodes.some((x) => x.n === e.n) && pt.episodes.push(e));
        });
        sr.langs.forEach((l) => !prev.langs.includes(l) && prev.langs.push(l));
    });
    const out = [...byId.values()];
    out.forEach((sr) => {
        sr.seasons.sort((a, b) => a.n - b.n);
        sr.seasons.forEach((t) => t.episodes.sort((a, b) => a.n - b.n));
        sr.totalEps = sr.seasons.reduce((n, t) => n + t.episodes.length, 0);
    });
    return out;
}

// Progreso: último capítulo abierto + capítulos vistos, por serie
let seriesProg = store.get(SERIES_PROG_KEY, {});
let serieDirty = false; // hubo cambios mientras la ficha estaba abierta: al volver se refresca la grilla
const progOf = (id) => seriesProg[id];
const seen = (id, sn, en) => !!(seriesProg[id] && seriesProg[id].w.includes(`${sn}x${en}`));
function markEpisode(serie, sn, en) {
    const p = seriesProg[serie.id] || { w: [] };
    const k = `${sn}x${en}`;
    if (!p.w.includes(k)) p.w.push(k);
    p.s = sn;
    p.e = en;
    p.t = Date.now();
    seriesProg[serie.id] = p;
    serieDirty = true;
    store.set(SERIES_PROG_KEY, seriesProg);
}

// Al cambiar de capítulo se mantiene el idioma/servidor que el usuario eligió la última vez
function pickServer(servers) {
    const pref = store.get(SERIES_SERVER_KEY, "");
    if (!pref) return 0;
    let i = servers.findIndex((x) => x.label === pref);
    if (i >= 0) return i;
    const lang = pref.split(" - ")[1];
    if (lang) {
        i = servers.findIndex((x) => x.label.split(" - ")[1] === lang);
        if (i >= 0) return i;
    }
    return 0;
}

// Paginador genérico para grillas grandes: dibuja por tandas y carga más al acercarse al final
function createPager(grid, moreBtn, build, page = 36) {
    let list = [];
    let shown = 0;
    const more = () => {
        const next = list.slice(shown, shown + page);
        const frag = document.createDocumentFragment();
        next.forEach((x, i) => {
            const n = build(x);
            n.classList.add("rise");
            n.style.setProperty("--i", Math.min(i, 14));
            frag.append(n);
        });
        grid.append(frag);
        shown += next.length;
        moreBtn.classList.toggle("hidden", shown >= list.length);
    };
    moreBtn.onclick = more;
    if ("IntersectionObserver" in window)
        new IntersectionObserver(([e]) => e.isIntersecting && more(), { rootMargin: "600px 0px" }).observe(moreBtn);
    return {
        set(l) {
            list = l;
            shown = 0;
            grid.replaceChildren();
            more();
        },
    };
}

function buildSerieCard(sr) {
    const btn = h("button", "block w-full min-w-0 text-left transition-transform active:scale-[.97]");
    const tile = h(
        "div",
        "relative aspect-[2/3] w-full overflow-hidden rounded-2xl ring-1 ring-white/5 shadow-[0_10px_26px_-14px_rgba(0,0,0,.95)]"
    );
    tile.style.background = tint(sr.title);
    const titleSpan = () =>
        h("span", "absolute inset-0 grid place-items-center p-3 text-center font-display text-sm font-bold text-brand-soft", sr.title);
    if (sr.image) {
        const img = h("img", "h-full w-full object-cover");
        img.alt = "";
        img.loading = "lazy";
        img.decoding = "async";
        img.referrerPolicy = "no-referrer";
        img.onerror = () => {
            img.remove();
            tile.prepend(titleSpan());
        };
        img.src = sr.image;
        tile.append(img);
    } else {
        tile.append(titleSpan());
    }
    const p = progOf(sr.id);
    if (p) tile.append(h("span", "absolute bottom-2 left-2 rounded-full bg-black/75 px-2 py-0.5 text-[10px] font-bold text-white", `T${p.s} E${p.e}`));
    btn.append(tile, h("p", "mt-2 line-clamp-2 text-[13px] font-semibold leading-tight", sr.title));
    btn.append(h("p", "text-xs text-muted", [sr.year, `${sr.seasons.length} temp.`].filter(Boolean).join(" · ")));
    btn.onclick = () => openSerie(sr);
    return btn;
}

const seriesPager = createPager(el.seriesGrid, el.seriesMore, buildSerieCard);

// Filtros: Todas · Seguir viendo · idioma disponible · género
function serieMatches(sr, cat) {
    if (cat === "all") return true;
    if (cat === "cont") return !!progOf(sr.id);
    if (cat.startsWith("lang:")) return sr.langs.includes(cat.slice(5));
    return sr.genres.includes(cat.slice(4));
}

function renderSerieChips() {
    const defs = [{ id: "all", label: "Todas" }];
    if (state.series.some((sr) => progOf(sr.id))) defs.push({ id: "cont", label: "Seguir viendo" });
    const langCount = new Map();
    const genCount = new Map();
    state.series.forEach((sr) => {
        sr.langs.forEach((l) => langCount.set(l, (langCount.get(l) || 0) + 1));
        sr.genres.forEach((g) => genCount.set(g, (genCount.get(g) || 0) + 1));
    });
    [...langCount].sort((a, b) => b[1] - a[1]).forEach(([l]) => defs.push({ id: "lang:" + l, label: prettyLang(l) }));
    [...genCount].filter(([, n]) => n >= 5).sort((a, b) => b[1] - a[1]).forEach(([g]) => defs.push({ id: "gen:" + g, label: g }));

    el.seriesChips.replaceChildren(
        ...defs.map((d) => {
            const on = state.serieCat === d.id;
            const b = h(
                "button",
                "h-9 shrink-0 rounded-full px-4 text-[13px] font-semibold transition-colors active:scale-95 " +
                    (on ? "bg-white text-ink-950 shadow-sm" : "bg-white/[0.06] text-zinc-300 hover:bg-white/10"),
                d.label
            );
            b.setAttribute("aria-pressed", String(on));
            b.onclick = () => {
                state.serieCat = d.id;
                renderSerieChips();
                renderSeries();
            };
            return b;
        })
    );
}

function renderSeries() {
    if (!state.seriesReady) return;
    const q = fold(state.serieQuery.trim());
    const cat = state.serieCat;
    const list = state.series.filter((sr) => serieMatches(sr, cat) && (!q || sr.key.includes(q)));
    if (cat === "cont") list.sort((a, b) => progOf(b.id).t - progOf(a.id).t); // la última que viste, primero
    if (!list.length) {
        el.seriesMore.classList.add("hidden");
        showMessage(
            el.seriesGrid,
            q
                ? `No hay series que coincidan con “${state.serieQuery.trim()}”. Probá con otro título.`
                : cat === "cont"
                  ? "Todavía no empezaste ninguna serie."
                  : "No hay series en esta categoría."
        );
        return;
    }
    seriesPager.set(list);
}

let seriesLoading = false;
async function cargarSeries() {
    if (state.seriesReady || seriesLoading) return;
    seriesLoading = true;
    const sk = document.createDocumentFragment();
    sk.append(h("p", "col-span-full text-center text-xs text-muted", "Cargando series… la primera vez puede tardar unos segundos."));
    for (let i = 0; i < 9; i++) sk.append(h("div", "aspect-[2/3] w-full animate-pulse rounded-2xl bg-ink-800"));
    el.seriesGrid.replaceChildren(sk);
    el.seriesMore.classList.add("hidden");
    try {
        const data = await leerCatalogo(SERIES_REMOTA, SERIES_LOCAL);
        const list = Array.isArray(data) ? data : data.series || data.items || [];
        state.series = buildSeriesCatalog(list);
        state.seriesReady = true;
    } catch (err) {
        console.error("Error al cargar series:", err);
        showMessage(el.seriesGrid, "No pudimos cargar las series. Revisá tu conexión e intentá de nuevo.", "Reintentar", cargarSeries);
        return;
    } finally {
        seriesLoading = false;
    }
    updateCount();
    renderSerieChips();
    renderSeries();
}

// ----- Ficha de la serie: reproductor arriba, temporadas y capítulos abajo -----
let serieScrollY = 0;
let sd = null; // referencias a las partes de la ficha abierta
const PLAY_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
const CHEV_L = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg>';
const CHEV_R = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>';

const flatEpisodes = (sr) => sr.seasons.flatMap((t) => t.episodes.map((e) => ({ s: t.n, e: e.n })));
const findEp = (sr, sn, en) => {
    const t = sr.seasons.find((x) => x.n === sn);
    return t && t.episodes.find((x) => x.n === en);
};

function openSerie(sr) {
    if (!state.serie) serieScrollY = window.scrollY; // para volver al mismo lugar de la grilla
    state.serie = sr;
    state.serieNow = null;
    const p = progOf(sr.id);
    state.serieSeason = p && sr.seasons.some((t) => t.n === p.s) ? p.s : sr.seasons[0].n;
    el.seriesBrowse.classList.add("hidden");
    el.serieDetail.classList.remove("hidden");

    sd = {
        player: h("div"),
        action: h("div", "pt-4"),
        seasons: h("div", "no-scrollbar flex items-center gap-2 overflow-x-auto pt-5"),
        list: h("div", "grid grid-cols-5 gap-2 pt-3 sm:grid-cols-8"),
    };
    const back = buildBackButton(closeSerie);

    const head = h("div", "flex gap-4 pt-4");
    const poster = h("div", "relative aspect-[2/3] w-[28%] max-w-[130px] shrink-0 overflow-hidden rounded-2xl ring-1 ring-white/10");
    poster.style.background = tint(sr.title);
    if (sr.image) {
        const img = h("img", "h-full w-full object-cover");
        img.alt = "";
        img.referrerPolicy = "no-referrer";
        img.onerror = () => img.remove();
        img.src = sr.image;
        poster.append(img);
    }
    const txt = h("div", "min-w-0 flex-1");
    txt.append(h("h1", "font-display text-lg font-semibold leading-tight", sr.title));
    const nT = sr.seasons.length;
    const meta = [sr.year, `${nT} ${nT === 1 ? "temporada" : "temporadas"}`, `${sr.totalEps} episodios`, sr.rating && `★ ${sr.rating}`]
        .filter(Boolean)
        .join(" · ");
    txt.append(h("p", "mt-1 text-sm text-muted", meta));
    const sub = [...sr.genres.slice(0, 3), ...sr.langs.map(prettyLang)].join(" · ");
    if (sub) txt.append(h("p", "mt-1 text-xs text-muted", sub));
    if (sr.description) txt.append(h("p", "mt-2 line-clamp-4 text-sm leading-relaxed text-zinc-400", sr.description));
    head.append(poster, txt);

    el.serieDetail.replaceChildren(back, sd.player, head, sd.action, sd.seasons, sd.list);
    renderSerieAction();
    renderSeasons();
    renderEpisodes();
    window.scrollTo(0, 0);
    if (IS_TV) back.focus({ preventScroll: true });
}

// Botón principal: "Continuar · T2 E5" o "Ver · T1 E1" (desaparece cuando ya se está reproduciendo)
function renderSerieAction() {
    const sr = state.serie;
    sd.action.classList.toggle("hidden", !!state.serieNow);
    const p = progOf(sr.id);
    const first = { s: sr.seasons[0].n, e: sr.seasons[0].episodes[0].n };
    const resume = p && findEp(sr, p.s, p.e);
    const target = resume ? { s: p.s, e: p.e } : first;
    const b = h(
        "button",
        "flex h-12 w-full items-center justify-center gap-2 rounded-full bg-brand text-[15px] font-semibold text-white shadow-[0_10px_26px_-12px_rgba(47,107,255,.95)] active:scale-[.98]"
    );
    b.innerHTML = PLAY_SVG;
    b.append(h("span", null, `${resume ? "Continuar" : "Ver"} · T${target.s} E${target.e}`));
    b.onclick = () => playEpisode(target.s, target.e);
    sd.action.replaceChildren(b);
}

function renderSeasons() {
    const sr = state.serie;
    if (sr.seasons.length < 2) {
        sd.seasons.replaceChildren(h("h2", "font-display text-[15px] font-semibold", "Episodios"));
        return;
    }
    sd.seasons.replaceChildren(
        ...sr.seasons.map((t) => {
            const on = t.n === state.serieSeason;
            const b = h(
                "button",
                "h-10 shrink-0 rounded-full px-4 text-sm font-semibold transition-colors active:scale-95 " +
                    (on ? "bg-white text-ink-950 shadow-sm" : "bg-white/[0.06] text-zinc-300 hover:bg-white/10"),
                `Temporada ${t.n}`
            );
            b.setAttribute("aria-pressed", String(on));
            b.onclick = () => {
                state.serieSeason = t.n;
                renderSeasons();
                renderEpisodes();
            };
            return b;
        })
    );
}

// Cuadrícula numerada: azul = reproduciendo, atenuado con ✓ = ya visto
function renderEpisodes() {
    const sr = state.serie;
    const t = sr.seasons.find((x) => x.n === state.serieSeason) || sr.seasons[0];
    const now = state.serieNow;
    sd.list.replaceChildren(
        ...t.episodes.map((e) => {
            const cur = !!now && now.s === t.n && now.e === e.n;
            const done = seen(sr.id, t.n, e.n);
            const b = h(
                "button",
                "relative grid h-12 place-items-center rounded-xl text-sm font-semibold tabular-nums transition-colors active:scale-95 " +
                    (cur ? "bg-brand text-white" : done ? "bg-white/5 text-zinc-500" : "bg-white/10 text-zinc-100"),
                String(e.n)
            );
            b.setAttribute("aria-label", `Episodio ${e.n}${cur ? " (reproduciendo)" : done ? " (visto)" : ""}`);
            if (cur) b.setAttribute("aria-current", "true");
            if (done && !cur) b.append(h("span", "absolute right-1.5 top-1 text-[10px] text-brand-soft", "✓"));
            b.onclick = () => playEpisode(t.n, e.n);
            return b;
        })
    );
}

function playEpisode(sn, en, serverIdx) {
    const sr = state.serie;
    const ep = sr && findEp(sr, sn, en);
    if (!ep) return;
    if (serverIdx == null) serverIdx = pickServer(ep.servers);
    state.serieNow = { s: sn, e: en };
    state.serieSeason = sn;
    markEpisode(sr, sn, en);

    const all = flatEpisodes(sr);
    const idx = all.findIndex((x) => x.s === sn && x.e === en);
    const prev = all[idx - 1];
    const next = all[idx + 1];

    const { box, host, unprotected } = buildEmbed(ep.servers[serverIdx].url, `${sr.title} · T${sn} E${en}`);

    const bar = h("div", "flex items-center gap-2 pt-3");
    const prevB = h("button", "grid size-10 shrink-0 place-items-center rounded-full bg-ink-800 text-zinc-200 ring-1 ring-white/10 active:scale-90 disabled:opacity-30");
    prevB.innerHTML = CHEV_L;
    prevB.setAttribute("aria-label", "Capítulo anterior");
    prevB.disabled = !prev;
    prevB.onclick = () => prev && playEpisode(prev.s, prev.e);
    const nextB = h("button", "flex h-10 shrink-0 items-center gap-1 rounded-full bg-brand pl-4 pr-3 text-sm font-semibold text-white active:scale-95 disabled:opacity-30", "Siguiente");
    nextB.insertAdjacentHTML("beforeend", CHEV_R);
    nextB.setAttribute("aria-label", "Capítulo siguiente");
    nextB.disabled = !next;
    nextB.onclick = () => next && playEpisode(next.s, next.e);
    bar.append(h("p", "min-w-0 flex-1 truncate font-display text-[15px] font-semibold", `Temporada ${sn} · Episodio ${en}`), prevB, nextB);

    const extra = h("div", "flex flex-col gap-3 pt-3");
    if (ep.servers.length > 1)
        extra.append(
            buildServerChips(ep.servers, serverIdx, (i) => {
                store.set(SERIES_SERVER_KEY, ep.servers[i].label); // se recuerda para los próximos capítulos
                playEpisode(sn, en, i);
            }),
            h("p", "text-xs text-muted", SERVER_HINT)
        );
    extra.append(...buildProtectionNodes(host, unprotected, () => playEpisode(sn, en, serverIdx)));

    sd.player.replaceChildren(box, bar, extra);
    renderSerieAction();
    renderSeasons();
    renderEpisodes();
    window.scrollTo(0, 0);
}

// Cierra la ficha (destruir el iframe corta el audio) y vuelve a la grilla
function closeSerie() {
    if (!state.serie) return;
    state.serie = null;
    state.serieNow = null;
    sd = null;
    el.serieDetail.replaceChildren();
    el.serieDetail.classList.add("hidden");
    el.seriesBrowse.classList.remove("hidden");
    if (serieDirty && state.seriesReady) {
        serieDirty = false;
        renderSerieChips(); // puede aparecer "Seguir viendo"
        renderSeries(); // y las etiquetas T2 E5 de las tarjetas
    }
    window.scrollTo(0, serieScrollY);
}

// En Películas y en Series el buscador del header filtra la grilla en lugar de abrir la búsqueda de canales
const inCatalog = () => state.tab === "movies" || state.tab === "series";

// Texto del contador del header según la pestaña
function updateCount() {
    if (state.tab === "movies") el.count.textContent = state.moviesReady ? `${state.movies.length} películas` : "Películas";
    else if (state.tab === "series") el.count.textContent = state.seriesReady ? `${state.series.length} series` : "Series";
    else if (state.channels.length) el.count.textContent = `${state.channels.length} canales`;
}

// Navegación inferior
function setNavActive(k) {
    Object.entries(el.navs).forEach(([name, b]) => {
        if (name === k) b.setAttribute("aria-current", "page");
        else b.removeAttribute("aria-current");
    });
}

function setTab(tab) {
    closeSearch();
    closeBar(false);
    closeMovie(); // si había una película abierta, se corta
    closeSerie(); // y lo mismo con una serie
    state.tab = tab;
    Object.entries(el.views).forEach(([k, v]) => v.classList.toggle("hidden", k !== tab));
    setNavActive(tab);

    // En Películas y Series el reproductor de canales no se usa: lo cortamos y lo ocultamos
    const inMovies = tab === "movies" || tab === "series";
    if (inMovies && state.current) stopPlayback();
    el.player.classList.toggle("hidden", inMovies);

    // El buscador del header filtra canales o películas según la pestaña
    el.search.value = "";
    state.query = "";
    state.movieQuery = "";
    state.serieQuery = "";
    el.clear.classList.add("hidden");
    el.clear.classList.remove("grid");
    const ph = tab === "movies" ? "Buscar películas" : tab === "series" ? "Buscar series" : "Buscar canales";
    el.search.placeholder = ph;
    el.search.setAttribute("aria-label", ph);
    updateCount();

    if (tab === "home") renderHome();
    else if (tab === "movies") {
        if (state.moviesReady) renderMovies();
        else cargarPeliculas();
    } else if (tab === "series") {
        if (state.seriesReady) {
            renderSerieChips();
            renderSeries();
        } else cargarSeries();
    } else renderFavs();
    window.scrollTo(0, 0);
}

// ---------- Buscador (header fijo + panel de resultados aparte) ----------
// El panel va desde debajo del header hasta el borde superior del teclado,
// así los resultados nunca quedan tapados.
function setStickyVars() {
    const root = document.documentElement.style;
    root.setProperty("--hdr", el.header.offsetHeight + "px");
    root.setProperty("--stk", el.header.offsetHeight + "px");
}

function layoutSearch() {
    setStickyVars();
    el.panel.style.top = Math.round(el.bar.getBoundingClientRect().bottom) + "px";
    const vv = window.visualViewport;
    const kb = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
    el.panel.style.bottom = kb + "px";
}

function openSearch() {
    if (state.searchOpen) return;
    state.searchOpen = true;
    el.panel.classList.remove("hidden");
    el.panel.classList.add("flex");
    el.searchClose.classList.remove("hidden");
    el.searchClose.classList.add("flex");
    setNavActive("search");
    layoutSearch();
    renderChips();
    renderSearch();
}

function closeSearch() {
    if (!state.searchOpen) return;
    state.searchOpen = false;
    el.panel.classList.add("hidden");
    el.panel.classList.remove("flex");
    el.searchClose.classList.add("hidden");
    el.searchClose.classList.remove("flex");
    el.search.value = "";
    state.query = "";
    state.cat = "all";
    el.clear.classList.add("hidden");
    el.clear.classList.remove("grid");
    el.search.blur();
    setNavActive(state.tab);
    el.bar.classList.add("hidden"); // el buscador vuelve a esconderse: queda solo la lupa
    setStickyVars();
}

// Lupa del header: muestra el buscador (y en canales abre el panel con categorías)
function startSearch() {
    el.bar.classList.remove("hidden");
    el.searchClose.classList.remove("hidden");
    el.searchClose.classList.add("flex");
    setStickyVars();
    if (inCatalog()) {
        closeMovie();
        closeSerie();
    } else openSearch();
    el.search.focus();
}

// Cierra el buscador, también en Películas/Series (donde no hay panel)
function closeBar(rerender = true) {
    if (state.searchOpen) return closeSearch();
    if (el.bar.classList.contains("hidden")) return;
    el.bar.classList.add("hidden");
    el.searchClose.classList.add("hidden");
    el.searchClose.classList.remove("flex");
    const had = state.movieQuery || state.serieQuery;
    el.search.value = "";
    state.query = state.movieQuery = state.serieQuery = "";
    el.clear.classList.add("hidden");
    el.clear.classList.remove("grid");
    el.search.blur();
    setStickyVars();
    if (rerender && had) {
        if (state.tab === "movies") renderMovies();
        else if (state.tab === "series") renderSeries();
    }
}

Object.entries(el.navs).forEach(
    ([k, b]) =>
        (b.onclick = () => {
            if (k === "search") startSearch();
            else setTab(k);
        })
);

// ---------- Favoritos ----------
function toggleFav(c) {
    if (state.favs.has(c.id)) state.favs.delete(c.id);
    else state.favs.add(c.id);
    store.set(FAV_KEY, [...state.favs]);

    const on = state.favs.has(c.id);
    rowList
        .filter((r) => r.id === c.id)
        .forEach((r) => {
            r.star.innerHTML = starSVG(on, 16);
            r.star.setAttribute("aria-pressed", String(on));
        });
    if (state.tab === "favs") renderFavs();
    renderInfo();
    heroSync();
}

el.btnFav.onclick = () => state.current && toggleFav(state.current);

// ---------- Información del canal ----------
function renderInfo() {
    const c = state.current;
    if (!c) return;
    el.info.classList.remove("hidden");

    el.infoLogo.replaceChildren(logoNode(c, "size-11 sm:size-12"));
    el.infoName.textContent = c.name;
    $("frame-logo").replaceChildren(logoNode(c, "size-9"));
    $("frame-title").textContent = c.name;
    $("frame-sub").textContent = c.category || "Señal en vivo";

    const liveTag = h("span", "flex shrink-0 items-center gap-1.5 rounded-full bg-red-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-red-400");
    liveTag.append(h("span", "live-dot size-1.5 rounded-full bg-red-500"), document.createTextNode("En vivo"));
    el.infoSub.replaceChildren(liveTag);
    if (c.category) el.infoSub.append(h("span", "truncate", c.category));

    const fav = state.favs.has(c.id);
    el.btnFav.classList.remove("hidden");
    el.btnFav.classList.add("grid");
    el.btnFav.innerHTML = starSVG(fav);
    el.btnFav.setAttribute("aria-pressed", String(fav));
    el.btnFav.setAttribute("aria-label", fav ? "Quitar de favoritos" : "Agregar a favoritos");

    // Selector de señales (solo si el canal tiene más de una)
    const label = $("options-label");
    if (c.options.length > 1) {
        label.textContent = `Señales disponibles · ${c.options.length}`;
        label.classList.remove("hidden");
        label.classList.add("flex");
        el.options.classList.remove("hidden");
        el.options.classList.add("flex");
        el.options.replaceChildren(
            ...c.options.map((o, i) => {
                const on = i === state.optionIndex;
                const b = h(
                    "button",
                    "flex h-11 min-w-[6rem] flex-1 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 text-sm font-semibold transition-colors active:scale-95 " +
                        (on ? "bg-white text-ink-950 shadow-sm" : "text-zinc-300 hover:bg-white/10 hover:text-white")
                );
                if (on) {
                    const eq = h("span", "eq");
                    eq.setAttribute("aria-hidden", "true");
                    eq.append(h("i"), h("i"), h("i"));
                    b.append(eq);
                }
                b.append(h("span", null, o.label));
                b.setAttribute("aria-pressed", String(on));
                b.onclick = () => play(c, i);
                return b;
            })
        );
    } else {
        label.classList.add("hidden");
        label.classList.remove("flex");
        el.options.classList.add("hidden");
        el.options.classList.remove("flex");
    }
}

// ---------- Estado del reproductor ----------
function setStatus(status, message) {
    el.ovIdle.classList.add("hidden");
    el.ovLoading.classList.toggle("hidden", status !== "loading");
    el.ovLoading.classList.toggle("flex", status === "loading");
    el.ovError.classList.toggle("hidden", status !== "error");
    el.ovError.classList.toggle("flex", status === "error");
    el.frame.classList.toggle("is-live", status === "ready");
    if (message) el.errorText.textContent = message;

    // Nunca usamos los controles nativos: mostramos los propios solo cuando ya reproduce
    el.video.controls = false;
    if (state.mode === "video" && state.ready) showControls();
    else {
        ctl.bar.classList.add(...HIDE);
        topBar.classList.add("opacity-0");
    }
    // Primera carga: fondo opaco. Si se corta y rebufferea: translúcido.
    el.ovLoading.classList.toggle("bg-black", !state.ready);
    el.ovLoading.classList.toggle("bg-black/55", state.ready);

    const multi = state.current && state.current.options.length > 1;
    el.btnNext.classList.toggle("hidden", !multi);

    const pipOk =
        state.mode === "video" &&
        (document.pictureInPictureEnabled || el.video.webkitSupportsPresentationMode) &&
        status === "ready";
    el.btnPip.classList.toggle("hidden", !pipOk);
    el.btnPip.classList.toggle("grid", pipOk);
}

function showError(message) {
    setStatus("error", message);
}

function teardown() {
    clearTimeout(loadTimer);
    dashFallback = null; // limpiamos cualquier respaldo de DASH pendiente
    session++;
    if (hls) {
        hls.destroy();
        hls = null;
    }
    if (shakaPlayer) {
        const sp = shakaPlayer;
        shakaPlayer = null;
        try {
            const r = sp.destroy();
            if (r && r.catch) r.catch(() => {});
        } catch {
            /* ya destruido */
        }
    }
    el.video.pause();
    el.video.removeAttribute("src");
    el.video.load();
    el.embed.dataset.active = "0";
    el.embed.src = "about:blank";
    state.mode = "none";
    state.ready = false;
}

function surface(mode) {
    state.mode = mode;
    el.video.classList.toggle("hidden", mode !== "video");
    el.embed.classList.toggle("hidden", mode !== "embed");
    armShield(mode === "embed");
}

// ---------- Escudo anti-publicidad (solo en canales embebidos) ----------
// Muchas páginas disparan el anuncio con el primer toque: lo absorbemos.
const adShield = document.getElementById("ad-shield");
const SHIELD_TAPS = 1; // toques que absorbe antes de dejar pasar al reproductor
let shieldTaps = 0;

function armShield(on) {
    shieldTaps = 0;
    if (adShield) adShield.classList.toggle("hidden", !on);
}

if (adShield) {
    adShield.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (++shieldTaps >= SHIELD_TAPS) adShield.classList.add("hidden");
    });
}

function tryPlay() {
    el.video.muted = false;
    const p = el.video.play();
    if (p && p.catch) {
        p.catch(() => {
            // Algunos navegadores bloquean el sonido: reproducimos sin audio.
            el.video.muted = true;
            el.video.play().catch(() => {});
        });
    }
}

// ---------- Reproducción ----------
const isHls = (u) => /\.m3u8(\?|#|$)/i.test(u);
const isDash = (u) => /\.mpd(\?|#|$)/i.test(u);
const isFile = (u) => /\.(mp4|webm|ogg)(\?|#|$)/i.test(u);

// ---------- Pantalla de reproducción ----------
let watchOpener = null;
function openWatch() {
    if (state.watch) return;
    state.watch = true;
    watchOpener = document.activeElement;
    el.watch.classList.remove("hidden");
    el.watch.scrollTop = 0;
    document.body.classList.add("overflow-hidden");
    if (document.documentElement.classList.contains("dpad")) el.watchBack.focus({ preventScroll: true });
}
function closeWatch() {
    if (!state.watch) return;
    state.watch = false;
    el.watch.classList.add("hidden");
    document.body.classList.remove("overflow-hidden");
    if (watchOpener && watchOpener.isConnected && document.documentElement.classList.contains("dpad")) {
        watchOpener.focus({ preventScroll: true });
    }
    watchOpener = null;
}

function play(channel, optionIndex = 0) {
    closeSearch();
    openWatch();
    state.current = channel;
    state.optionIndex = optionIndex;

    state.recents = [channel.id, ...state.recents.filter((id) => id !== channel.id)].slice(0, 12);
    store.set(RECENTS_KEY, state.recents);
    refreshActive();
    renderStrip();
    renderInfo();

    const option = channel.options[optionIndex];
    if (!option) {
        teardown();
        surface("none");
        showError("Este canal no tiene una señal disponible.");
        return;
    }

    loadSource(option);
}

// Si la señal no empieza en 15 s, mostramos el error en vez de girar para siempre
function armTimeout(id, ms = 15000) {
    clearTimeout(loadTimer);
    loadTimer = setTimeout(() => {
        const cargando = !el.ovLoading.classList.contains("hidden");
        if (id === session && cargando && !state.ready) {
            teardown();
            surface("none");
            showError("La señal tardó demasiado en responder. Probá de nuevo o elegí otra opción.");
        }
    }, ms);
}

// --- GENERADOR DINÁMICO DE ENLACES FLOW ---
// Estrategia: PRIMERO intentamos pedir un token fresco a Flow igual que el HTML original
// (pegándole a chromecast.cvattv.com.ar/.../SA_Live_dash_cenc/..., que redirige a un host
// de edge con token nuevo). SOLO si eso falla (al pedir el token O al reproducir, porque
// a veces el token se obtiene pero Shaka igual se come un 403), caemos a la URL fija de
// lista.json que vos mantenés actualizada con un token fresco.
const flowTokenCache = new Map(); // "carpeta/flowId" -> { url, exp }
const FLOW_TOKEN_MARGEN = 60; // segundos de margen antes del vencimiento real

function expDeToken(token) {
    try {
        const payload = token.replace("tok_", "").split(".")[1];
        return Number(JSON.parse(atob(payload)).exp) || 0;
    } catch {
        return 0;
    }
}

async function pedirToken(url) {
    const r = await fetch(url);
    const destino = r.url; // fetch ya siguió la redirección
    const token = destino.split("/").find((x) => x.startsWith("tok_"));
    if (!token) throw new Error("La respuesta de Flow no trajo token");
    return { host: new URL(destino).hostname, token };
}

async function pedirTokenFresco(carpeta, flowId) {
    const tokenUrl = `https://chromecast.cvattv.com.ar/live/${carpeta}/${flowId}/SA_Live_dash_cenc/${flowId}.mpd`;
    try {
        return await pedirToken(tokenUrl);
    } catch (e) {
        // Si el fetch directo falla (por ejemplo, CORS), lo intentamos por el mismo worker que ya usamos para las manifests
        console.warn("Fetch directo del token falló, probando por el worker:", e);
        const porWorker = "https://solitary-leaf-c54c.kentuckyr2.workers.dev/?url=" + encodeURIComponent(tokenUrl);
        return await pedirToken(porWorker);
    }
}

// Devuelve { url, esFresco }. esFresco=true significa que la URL viene de pedir un token nuevo
// (y por lo tanto, si Shaka falla al reproducir, vale la pena reintentar con la URL fija).
async function obtenerUrlMpd(opcion) {
    const urlFija = opcion.url;

    // PRIMERO: intentamos el camino del HTML original (token fresco).
    // Solo si eso falla, volvemos a la URL fija de lista.json.
    const extraccion = urlFija.match(/\/live\/(c\d+eds)\/([^\/]+)\/SA_Live_dash_enc/);

    // Si la URL no tiene el formato de Flow, no hay token que pedir: va directo la fija
    if (!extraccion) return { url: urlFija, esFresco: false };

    const [, carpeta, flowId] = extraccion;
    const cacheKey = `${carpeta}/${flowId}`;
    const ahora = Math.floor(Date.now() / 1000);

    // ¿Tenemos ya un token fresco en caché y todavía vivo?
    const cacheado = flowTokenCache.get(cacheKey);
    if (cacheado && cacheado.exp - FLOW_TOKEN_MARGEN > ahora) {
        console.log("♻️ Token en caché todavía válido para", flowId);
        return { url: cacheado.url, esFresco: true };
    }

    try {
        const { host, token } = await pedirTokenFresco(carpeta, flowId);
        const urlDinamica = `https://${host}/${token}/live/${carpeta}/${flowId}/SA_Live_dash_enc/${flowId}.mpd`;
        flowTokenCache.set(cacheKey, { url: urlDinamica, exp: expDeToken(token) || ahora + 600 });
        console.log("🌐 Token fresco obtenido para", flowId);
        return { url: urlDinamica, esFresco: true };
    } catch (e) {
        console.warn("⚠️ No se pudo obtener token fresco para", flowId, "→ usando URL fija de lista.json");
        return { url: urlFija, esFresco: false };
    }
}
// ------------------------------------------

async function loadSource(option) {
    teardown();
    const id = session;
    setStatus("loading");

    let urlFinal = option.url;
    let tokenFresco = false;

    // Si es DASH, resolvemos la URL (fresca si se puede, fija si no)
    if (isDash(option.url)) {
        const r = await obtenerUrlMpd(option);
        if (id !== session) return; // el usuario cambió de canal mientras pedíamos el token
        urlFinal = r.url;
        tokenFresco = r.esFresco;
    }

    // Si terminamos usando un token fresco, guardamos la URL fija como respaldo
    // para el caso de que Shaka falle al reproducir y haya que reintentar
    dashFallback = tokenFresco ? { option, urlFija: option.url } : null;

    const url = urlFinal;
    armTimeout(id);

    if (isHls(url)) {
        surface("video");
        playHls(url, id);
    } else if (isDash(url)) {
        if (window.ExoPlayer) {
            // APK de Android: ExoPlayer nativo (sin Shaka, sin CORS)
            clearTimeout(loadTimer);
            setStatus("ready");
            reproducirCanalNativo({ ...option, url });
        } else {
            surface("video");
            playDash({ ...option, url }, id);
        }
    } else if (isFile(url)) {
        surface("video");
        el.video.src = url;
        tryPlay();
    } else {
        // Cualquier otra URL se trata como página embebida (iframe)
        surface("embed");
        el.embed.dataset.active = "1";
        el.embed.onload = () => {
            if (id === session && el.embed.dataset.active === "1") setStatus("ready");
        };
        el.embed.src = url;
    }
}

function playHls(url, id) {
    if (window.Hls && Hls.isSupported()) {
        let networkRetries = 0;
        let mediaRetries = 0;
        hls = new Hls({ lowLatencyMode: true });
        hls.loadSource(url);
        hls.attachMedia(el.video);

        hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (id === session) tryPlay();
        });

        hls.on(Hls.Events.ERROR, (_e, data) => {
            if (id !== session || !data.fatal) return;
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries < 2) {
                networkRetries++;
                hls.startLoad();
            } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 2) {
                mediaRetries++;
                hls.recoverMediaError();
            } else {
                teardown();
                surface("none");
                showError(`La señal no responde (${data.details || "error"}). Probá de nuevo o elegí otra opción.`);
            }
        });
    } else if (el.video.canPlayType("application/vnd.apple.mpegurl")) {
        // Safari / iOS reproducen HLS de forma nativa
        el.video.src = url;
        tryPlay();
    } else {
        surface("none");
        showError("Tu navegador no soporta reproducción HLS.");
    }
}

// Control remoto dentro del reproductor nativo
function teclaNativa(tecla) {
    const player = window.ExoPlayer;
    const cambiar = { KEYCODE_DPAD_UP: 1, KEYCODE_CHANNEL_UP: 1, KEYCODE_DPAD_DOWN: -1, KEYCODE_CHANNEL_DOWN: -1 }[tecla];
    if (tecla === "KEYCODE_BACK") {
        player.close();
        stopPlayback(); // vuelve directo a la lista
    } else if (cambiar) {
        player.close();
        setTimeout(() => zap(cambiar), 300); // le damos tiempo a cerrar antes de abrir el otro canal
    } else if (["KEYCODE_DPAD_CENTER", "KEYCODE_ENTER", "KEYCODE_MEDIA_PLAY_PAUSE"].includes(tecla)) {
        player.showController();
        player.playPause();
    } else if (tecla === "KEYCODE_DPAD_LEFT" || tecla === "KEYCODE_DPAD_RIGHT") {
        player.showController();
    }
}

// Convierte una llave hexadecimal (la que usa Shaka) a base64url (la que pide ClearKey nativo)
function hexToB64Url(hex) {
    const bytes = hex.match(/.{1,2}/g).map((b) => parseInt(b, 16));
    return btoa(String.fromCharCode.apply(null, bytes))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
}

function reproducirCanalNativo(option) {
    // Verificamos que estemos corriendo en la app nativa de Android
    // (este plugin se expone como window.ExoPlayer, no como window.plugins.ExoPlayer)
    if (!window.ExoPlayer) {
        console.warn("ExoPlayer solo funciona en la APK de Android instalada.");
        return;
    }

    // Diseño del reproductor nativo: logo + nombre + "En vivo", con el azul de la app.
    // Los colores van en formato Android #AARRGGBB (los dos primeros dígitos son la opacidad).
    const canal = state.current || {};
    const ACENTO = "#ff7aa2ff";
    // Android no decodifica SVG, así que esos logos no se mandan
    const logo = /^https?:\/\//i.test(canal.logo || "") && !/\.svg(\?|#|$)/i.test(canal.logo) ? canal.logo : "";

    // Parámetros que entiende el plugin cordova-plugin-exoplayer (versión parcheada)
    let options = {
        url: option.url,
        autoPlay: true,
        aspectRatio: "FIT_SCREEN",
        showBuffering: true, // indicador de carga cuando se corta la señal
        hideTimeout: 4000, // los controles se ocultan solos a los 4 segundos
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        // Cabeceras de red que descubriste en la ingeniería inversa
        headers: {
            "Origin": "https://portal.app.flow.com.ar",
            "Referer": "https://portal.app.flow.com.ar/"
        },
        // Sin este objeto el plugin no muestra los controles (pausa, adelantar, etc.)
        controller: {
            streamTitle: canal.name || "",
            // Segunda línea, debajo del nombre (reemplaza a la barra de progreso)
            streamDescription: ["● EN VIVO", canal.category].filter(Boolean).join("  ·  "),
            hideProgress: true, // es TV en vivo: ocultamos la barra de progreso
            // Solo play/pausa: en vivo no tiene sentido adelantar ni retroceder (null = quitar botón)
            controlIcons: {
                exo_rew: null,
                exo_ffwd: null,
                exo_prev: null,
                exo_next: null
            },
            // El plugin revienta (Color.parseColor("")) si faltan estos colores, así que los pasamos siempre
            textColor: "#ffffffff",
            buttonsColor: ACENTO,
            bufferingColor: ACENTO
        }
    };
    if (logo) options.controller.streamImage = logo;

    // Si el canal tiene DRM ClearKey, armamos la licencia local que ExoPlayer necesita
    if (option.keyId && option.key) {
        options.clearKeyJson = JSON.stringify({
            keys: [
                {
                    kty: "oct",
                    kid: hexToB64Url(option.keyId),
                    k: hexToB64Url(option.key)
                }
            ],
            type: "temporary"
        });
    }

    // Llamamos al reproductor nativo de Android en pantalla completa
    window.ExoPlayer.show(
        options,
        function (evento) {
            if (!evento) return;
            // El plugin ya no muestra los controles solo: los mostramos al tocar la pantalla
            if (evento.eventType === "TOUCH_EVENT" && evento.eventAction === "ACTION_UP") {
                window.ExoPlayer.showController();
            }
            // Con el reproductor nativo abierto, las teclas del control llegan solo por acá
            if (evento.eventType === "KEY_EVENT" && evento.eventAction === "ACTION_UP") teclaNativa(evento.eventKeycode);
        },
        function (error) {
            console.error("Error en ExoPlayer nativo:", error);
            // Si estábamos con un token fresco y el nativo falló, reintentamos con la URL fija de lista.json
            if (dashFallback) {
                const fb = dashFallback;
                console.warn("Fallo nativo con token fresco, reintentando con URL fija de lista.json");
                dashFallback = null;
                reproducirCanalNativo({ ...fb.option, url: fb.urlFija });
                return;
            }
            alert("Error al reproducir el canal: " + JSON.stringify(error));
        }
    );
}

let shakaReady = false;
async function playDash(option, id) {
    if (!window.shaka) {
        surface("none");
        showError("El motor de reproducción premium no está disponible.");
        return;
    }

    if (!shakaReady) {
        shaka.polyfill.installAll();
        shakaReady = true;
    }
    if (!shaka.Player.isBrowserSupported()) {
        surface("none");
        showError("Tu navegador no soporta reproducción DASH.");
        return;
    }

    const player = new shaka.Player();
    shakaPlayer = player;

    // Helper: si estamos con token fresco y algo falla, reintentar con la URL fija de lista.json
    const intentarFallback = () => {
        if (!dashFallback) return false;
        const fb = dashFallback;
        console.warn("Fallo con token fresco, reintentando con URL fija de lista.json");
        // teardown() limpia dashFallback y sube session (así el error handler viejo no vuelve a dispararse)
        teardown();
        surface("video");
        setStatus("loading");
        // playDash se vuelve a llamar con la URL fija; dashFallback ya quedó en null,
        // así que si esto también falla, se muestra el error sin loop.
        playDash({ ...fb.option, url: fb.urlFija }, session);
        return true;
    };

    // --- ENRUTAMIENTO POR CLOUDFLARE WORKER PARA EVADIR CORS ---
    player.getNetworkingEngine().registerRequestFilter(function (type, request) {
        const workerUrl = "https://solitary-leaf-c54c.kentuckyr2.workers.dev/?url=";

        // Verificamos que la URL exista y no haya pasado ya por el proxy
        if (request.uris[0] && !request.uris[0].startsWith(workerUrl)) {
            request.uris[0] = workerUrl + encodeURIComponent(request.uris[0]);
        }
    });
    // ---------------------------------------------

    // --- FILTRO DE MANIFIESTO (FORZAR CLEARKEY) ---
    player.getNetworkingEngine().registerResponseFilter(function (type, response) {
        // Solo interceptamos la descarga del archivo .mpd (el manifiesto)
        if (type === shaka.net.NetworkingEngine.RequestType.MANIFEST) {
            // Convertimos la respuesta a texto
            let manifestText = shaka.util.StringUtils.fromUTF8(response.data);

            // Corrompemos los UUID oficiales de Widevine y PlayReady
            // para que Android no los reconozca y se vea obligado a usar ClearKey
            manifestText = manifestText.replace(/edef8ba9-79d6-4ace-a3c8-27dcd51d21ed/gi, "00000000-0000-0000-0000-000000000000");
            manifestText = manifestText.replace(/9a04f079-9840-4286-ab92-e65be0885f95/gi, "00000000-0000-0000-0000-000000000000");

            // Devolvemos el manifiesto modificado al reproductor
            response.data = shaka.util.StringUtils.toUTF8(manifestText);
        }
    });
    // ----------------------------------------------

    // Si el canal trae llaves ClearKey, se las pasamos al motor
    if (option.keyId && option.key) {
        player.configure({
            drm: {
                clearKeys: {
                    [option.keyId]: option.key
                },
                // Obligamos al reproductor a ignorar Widevine de Android y usar nuestras llaves locales
                preferredKeySystems: ['org.w3.clearkey']
            }
        });
    }

    player.addEventListener("error", (e) => {
        if (id !== session) return;
        const d = e.detail || {};
        console.error("Shaka error:", d);
        // Los errores no críticos (p. ej. un segmento que se reintenta) no cortan la señal
        const critical = !window.shaka.util || d.severity === shaka.util.Error.Severity.CRITICAL;
        if (!critical) return;
        // Si teníamos un token fresco y falla, probamos con la URL fija antes de rendirnos
        if (intentarFallback()) return;
        teardown();
        surface("none");
        showError(`La señal DASH falló (Shaka ${d.code ?? "?"}, categoría ${d.category ?? "?"}). Revisá la consola para más detalle.`);
    });

    try {
        await player.attach(el.video);
        if (id !== session) return;
        await player.load(option.url);
        if (id === session) tryPlay();
    } catch (e) {
        if (id !== session) return; // sesión cambió (fallback o cambio de canal)
        console.error("Shaka load error:", e);
        // Si teníamos un token fresco y el load falló, probamos con la URL fija antes de rendirnos
        if (intentarFallback()) return;
        teardown();
        surface("none");
        showError(`No se pudo cargar la señal DASH (Shaka ${e && e.code ? e.code : "?"}, categoría ${e && e.category ? e.category : "?"}).`);
    }
}

// Eventos del <video>
el.video.addEventListener("playing", () => {
    if (state.mode === "video") {
        state.ready = true;
        setStatus("ready");
    }
});
el.video.addEventListener("waiting", () => {
    if (state.mode === "video") setStatus("loading");
});
el.video.addEventListener("error", () => {
    if (state.mode === "video" && el.video.getAttribute("src")) {
        showError("No se pudo cargar este video.");
    }
});

// Botones del reproductor
el.btnRetry.onclick = () => {
    const opt = state.current && state.current.options[state.optionIndex];
    if (opt) loadSource(opt);
};

el.btnNext.onclick = () => {
    if (!state.current) return;
    const next = (state.optionIndex + 1) % state.current.options.length;
    play(state.current, next);
};

el.btnPip.onclick = async () => {
    try {
        if (document.pictureInPictureElement) await document.exitPictureInPicture();
        else if (el.video.requestPictureInPicture) await el.video.requestPictureInPicture();
        else if (el.video.webkitSetPresentationMode) el.video.webkitSetPresentationMode("picture-in-picture");
    } catch (err) {
        console.warn("PiP no disponible:", err);
    }
};

// ---------- Controles propios ----------
const ICONS = {
    play: '<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>',
    pause: '<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>',
    volume: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z" fill="currentColor"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/></svg>',
    muted: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z" fill="currentColor"/><path d="m16 9.5 5 5M21 9.5l-5 5"/></svg>',
    enter: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
    exit: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>',
};

function showControls() {
    if (state.mode !== "video" || !state.ready) return;
    ctl.bar.classList.remove(...HIDE);
    topBar.classList.remove("opacity-0");
    clearTimeout(hideTimer);
    if (!el.video.paused) hideTimer = setTimeout(hideControls, 3000);
}

function hideControls() {
    if (el.video.paused) return;
    ctl.bar.classList.add(...HIDE);
    topBar.classList.add("opacity-0");
}

const fmtTime = (s) => {
    s = Math.max(0, Math.floor(s || 0));
    const m = Math.floor(s / 60);
    return `${m}:${String(s % 60).padStart(2, "0")}`;
};

function updatePlayIcon() {
    const paused = el.video.paused;
    ctl.play.innerHTML = paused ? ICONS.play : ICONS.pause;
    ctl.play.setAttribute("aria-label", paused ? "Reproducir" : "Pausar");
    if (paused) showControls();
}

function updateMuteIcon() {
    const m = el.video.muted || el.video.volume === 0;
    ctl.mute.innerHTML = m ? ICONS.muted : ICONS.volume;
    ctl.mute.setAttribute("aria-label", m ? "Activar sonido" : "Silenciar");
}

// En Cordova: al entrar a pantalla completa giramos a horizontal y ocultamos
// la barra de estado y la de navegación. Al salir, se restaura todo.
// Requiere los plugins cordova-plugin-screen-orientation y cordova-plugin-fullscreen.
let lastFs = false;
function setImmersive(on) {
    if (!window.cordova) return;
    try {
        const so = window.screen && window.screen.orientation;
        if (so) {
            if (on && so.lock) {
                const r = so.lock("landscape");
                if (r && r.catch) r.catch(() => {});
            } else if (!on && so.unlock) {
                so.unlock();
            }
        }
    } catch (err) {
        console.warn("Orientación no disponible:", err);
    }
    const af = window.AndroidFullScreen;
    if (af) {
        const noop = () => {};
        if (on) af.immersiveMode(noop, noop);
        else af.showSystemUI(noop, noop);
    }
}

function updateFsIcon() {
    const on = !!(document.fullscreenElement || document.webkitFullscreenElement);
    ctl.fs.innerHTML = on ? ICONS.exit : ICONS.enter;
    ctl.fs.setAttribute("aria-label", on ? "Salir de pantalla completa" : "Pantalla completa");
    if (on !== lastFs) {
        lastFs = on;
        setImmersive(on);
    }
}

// Si el video tiene duración (no es en vivo) mostramos progreso y tiempo
function updateProgress() {
    const d = el.video.duration;
    const finite = Number.isFinite(d) && d > 0;
    ctl.seek.classList.toggle("hidden", !finite);
    ctl.time.classList.toggle("hidden", !finite);
    ctl.live.classList.toggle("hidden", finite);
    if (!finite) return;
    const p = (el.video.currentTime / d) * 100;
    ctl.seek.value = String(Math.round(p * 10));
    ctl.seek.style.setProperty("--p", p + "%");
    ctl.time.textContent = `${fmtTime(el.video.currentTime)} / ${fmtTime(d)}`;
}

function togglePlay() {
    if (el.video.paused) el.video.play().catch(() => {});
    else el.video.pause();
}

function toggleFullscreen() {
    const d = document;
    if (d.fullscreenElement || d.webkitFullscreenElement) {
        (d.exitFullscreen || d.webkitExitFullscreen).call(d);
    } else if (el.frame.requestFullscreen) {
        el.frame.requestFullscreen().catch(() => {});
    } else if (el.frame.webkitRequestFullscreen) {
        el.frame.webkitRequestFullscreen();
    } else if (el.video.webkitEnterFullscreen) {
        // iPhone: solo permite pantalla completa con su propio reproductor
        el.video.webkitEnterFullscreen();
    }
}

ctl.play.onclick = togglePlay;
ctl.mute.onclick = () => {
    el.video.muted = !el.video.muted;
    if (!el.video.muted && el.video.volume === 0) el.video.volume = 1;
};
ctl.fs.onclick = toggleFullscreen;
ctl.seek.addEventListener("input", () => {
    const d = el.video.duration;
    if (Number.isFinite(d)) el.video.currentTime = (Number(ctl.seek.value) / 1000) * d;
    ctl.seek.style.setProperty("--p", Number(ctl.seek.value) / 10 + "%");
});

// Mostrar/ocultar al mover el mouse o tocar el video
el.frame.addEventListener("pointermove", showControls);
el.frame.addEventListener("click", (e) => {
    if (e.target !== el.video) return;
    if (ctl.bar.classList.contains("opacity-0")) showControls();
    else togglePlay();
});
ctl.bar.addEventListener("pointerdown", () => clearTimeout(hideTimer));
ctl.bar.addEventListener("pointerup", showControls);

el.video.addEventListener("play", updatePlayIcon);
el.video.addEventListener("pause", updatePlayIcon);
el.video.addEventListener("volumechange", updateMuteIcon);
el.video.addEventListener("timeupdate", updateProgress);
el.video.addEventListener("durationchange", updateProgress);
document.addEventListener("fullscreenchange", updateFsIcon);
document.addEventListener("webkitfullscreenchange", updateFsIcon);

updatePlayIcon();
updateMuteIcon();
updateFsIcon();

// ---------- Búsqueda ----------
el.search.addEventListener("focus", () => {
    if (!inCatalog() && !document.documentElement.classList.contains("dpad")) openSearch();
});

let movieSearchTimer = null;
el.search.addEventListener("input", () => {
    if (inCatalog()) {
        const q = el.search.value;
        el.clear.classList.toggle("hidden", !q);
        el.clear.classList.toggle("grid", !!q);
        closeMovie();
        closeSerie();
        clearTimeout(movieSearchTimer);
        if (state.tab === "movies") {
            state.movieQuery = q;
            movieSearchTimer = setTimeout(renderMovies, 150);
        } else {
            state.serieQuery = q;
            movieSearchTimer = setTimeout(renderSeries, 150);
        }
        return;
    }
    openSearch();
    state.query = el.search.value;
    el.clear.classList.toggle("hidden", !state.query);
    el.clear.classList.toggle("grid", !!state.query);
    renderSearch();
});

el.clear.onclick = () => {
    el.search.value = "";
    el.search.dispatchEvent(new Event("input"));
    el.search.focus();
};

el.searchClose.onclick = () => closeBar();
$("btn-lupa").onclick = () => (el.bar.classList.contains("hidden") ? startSearch() : closeBar());

el.search.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
        if (document.documentElement.classList.contains("dpad")) {
            e.preventDefault();
            moveFocus("down"); // con control remoto: pasa a lo que está debajo del buscador
        } else if (inCatalog()) el.search.blur();
        else if (!state.searchOpen) openSearch();
        else el.search.blur(); // cierra el teclado, deja los resultados a la vista
    }
    if (e.key === "Escape") closeBar();
});

// Reacomoda el panel cuando aparece/desaparece el teclado o cambia la orientación
if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", () => state.searchOpen && layoutSearch());
    window.visualViewport.addEventListener("scroll", () => state.searchOpen && layoutSearch());
}
window.addEventListener("resize", () => {
    setStickyVars();
    if (state.searchOpen) layoutSearch();
});
setStickyVars();
window.addEventListener("load", setStickyVars);

// Vibración suave al tocar botones (donde el dispositivo lo permite)
document.addEventListener("click", (e) => {
    if (navigator.vibrate && e.target.closest("button")) navigator.vibrate(8);
});

// ---------- Atrás (Android, Tizen, webOS, teclado) ----------
function inFs() {
    return document.fullscreenElement || document.webkitFullscreenElement;
}
function enterFs() {
    try {
        const f = el.frame;
        const r = f.requestFullscreen || f.webkitRequestFullscreen;
        if (r && !inFs()) Promise.resolve(r.call(f)).catch(() => {});
    } catch {
        /* sin pantalla completa */
    }
}
function handleBack() {
    const d = document;
    if (inFs()) (d.exitFullscreen || d.webkitExitFullscreen).call(d);
    else if (state.watch) stopPlayback();
    else if (state.searchOpen || !el.bar.classList.contains("hidden")) closeBar();
    else if (state.movie) closeMovie();
    else if (state.serie) closeSerie();
    else if (state.tab !== "home") setTab("home");
    else if (navigator.app && navigator.app.exitApp) navigator.app.exitApp();
    else if (window.tizen && tizen.application) tizen.application.getCurrentApplication().exit();
    else if (window.webOS && webOS.platformBack) webOS.platformBack();
}
document.addEventListener("deviceready", () => document.addEventListener("backbutton", handleBack, false), false);

// ---------- Control remoto: navegación espacial con las flechas ----------
function focusables() {
    const sel = 'button:not([disabled]):not([tabindex="-1"]), input, [tabindex="0"]';
    return [...document.querySelectorAll(sel)].filter((n) => {
        if (n.closest("#controls")) return false;
        // Las estrellas tapan las tarjetas y traban el recorrido (el favorito se marca desde el reproductor)
        if (n.classList.contains("fav-star")) return false;
        if (state.watch && !n.closest("#watch")) return false;
        if (state.searchOpen && !n.closest("#search-bar, #search-panel")) return false;
        const r = n.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && n.getClientRects().length;
    });
}

// Último lugar enfocado: si la pantalla se vuelve a dibujar, seguimos desde ahí y no desde el principio
let lastSpot = null;
document.addEventListener("focusin", (e) => {
    const r = e.target.getBoundingClientRect();
    lastSpot = { x: r.left + r.width / 2 + window.scrollX, y: r.top + r.height / 2 + window.scrollY };
});

function focusOn(n) {
    n.focus({ preventScroll: true });
    // Centrado, para que no quede escondido detrás del header o de la barra inferior
    n.scrollIntoView({ block: "center", inline: "nearest" });
}

function moveFocus(dir) {
    const cur = document.activeElement;
    const all = focusables();
    if (!cur || cur === document.body || !cur.getBoundingClientRect().width) {
        const dist = (n) => {
            const r = n.getBoundingClientRect();
            return Math.hypot(r.left + r.width / 2 + window.scrollX - lastSpot.x, r.top + r.height / 2 + window.scrollY - lastSpot.y);
        };
        if (lastSpot) all.sort((m, n) => dist(m) - dist(n));
        if (all[0]) focusOn(all[0]);
        return;
    }
    const a = cur.getBoundingClientRect();
    const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    const horizontal = dir === "left" || dir === "right";
    let best = null, bestScore = Infinity;
    for (const n of all) {
        if (n === cur) continue;
        const r = n.getBoundingClientRect();
        const dx = r.left + r.width / 2 - ax, dy = r.top + r.height / 2 - ay;
        let prim;
        if (dir === "left" && dx < -2) prim = -dx;
        else if (dir === "right" && dx > 2) prim = dx;
        else if (dir === "up" && dy < -2) prim = -dy;
        else if (dir === "down" && dy > 2) prim = dy;
        else continue;
        // ¿Está en la misma fila (izquierda/derecha) o columna (arriba/abajo)?
        const inLine = horizontal ? r.top < a.bottom && r.bottom > a.top : r.left < a.right && r.right > a.left;
        // En horizontal se prefiere siempre la misma fila; en vertical, la fila más cercana
        const score = prim + Math.abs(horizontal ? dy : dx) * (inLine ? 0.3 : 2.5) + (horizontal && !inLine ? 10000 : 0);
        if (score < bestScore) [best, bestScore] = [n, score];
    }
    if (best) focusOn(best);
}

// Teclas de Tizen (Samsung): hay que registrarlas
try {
    if (window.tizen && tizen.tvinputdevice)
        ["ChannelUp", "ChannelDown", "MediaPlay", "MediaPause", "MediaPlayPause", "MediaStop"].forEach((k) => {
            try { tizen.tvinputdevice.registerKey(k); } catch {}
        });
} catch {}

document.addEventListener("keydown", (e) => {
    const k = e.keyCode, root = document.documentElement;
    const dir = { 37: "left", 38: "up", 39: "right", 40: "down" }[k];
    const typing = e.target === el.search;

    // Atrás: Escape, GoBack, Tizen 10009, webOS 461, Backspace fuera del buscador
    if (k === 27 || k === 10009 || k === 461 || e.key === "GoBack" || (k === 8 && !typing)) {
        e.preventDefault();
        handleBack();
        return;
    }
    // Canal +/- (Tizen 427/428, ChannelUp/Down, y Re Pág/Av Pág en pantalla completa)
    const chUp = k === 427 || e.key === "ChannelUp" || (inFs() && k === 33);
    const chDown = k === 428 || e.key === "ChannelDown" || (inFs() && k === 34);
    if (chUp || chDown) {
        e.preventDefault();
        if (!e.repeat) zap(chUp ? 1 : -1);
        return;
    }
    // Reproducir / pausar
    if ([415, 19, 10252, 179].includes(k) || e.key === "MediaPlayPause") {
        e.preventDefault();
        ctl.play.click();
        return;
    }
    if (dir) {
        root.classList.add("dpad"); // activa el resaltado de foco
        if (inFs()) {
            if (dir === "left" || dir === "right") showControls();
            else if (!e.repeat) zap(dir === "up" ? 1 : -1); // arriba = canal siguiente
            e.preventDefault();
            return;
        }
        if (typing && (dir === "left" || dir === "right")) return; // mover el cursor del texto
        e.preventDefault();
        moveFocus(dir);
        return;
    }
    if (k === 13 && document.activeElement === el.frame) {
        e.preventDefault();
        if (inFs()) ctl.play.click();
        else enterFs();
    } else if (k === 13 && inFs()) {
        e.preventDefault();
        ctl.play.click();
    }
});

// Un toque o mouse apaga el resaltado de foco (solo si no es una TV)
document.addEventListener("pointerdown", () => !IS_TV && document.documentElement.classList.remove("dpad"));

// Header: se compacta y gana borde al scrollear
let hdrScrolled = false;
window.addEventListener(
    "scroll",
    () => {
        const on = window.scrollY > 8;
        if (on === hdrScrolled) return;
        hdrScrolled = on;
        el.header.classList.toggle("scrolled", on);
        setTimeout(() => {
            setStickyVars();
            observePlayer();
        }, 340); // cuando termina la animación, recalcula las alturas
    },
    { passive: true }
);

// ---------- Mini reproductor flotante ----------
// Al scrollear y salir el reproductor de pantalla, el mismo video pasa a una ventana flotante.
const miniPlay = $("mini-play");
let mini = false, miniOff = false, playerOut = false, po = null;
el.player = $("player");

function syncMini() {
    miniPlay.innerHTML = el.video.paused ? ICONS.play : ICONS.pause;
    miniPlay.setAttribute("aria-label", el.video.paused ? "Reproducir" : "Pausar");
    miniPlay.classList.toggle("hidden", state.mode === "embed"); // el iframe no se puede pausar desde acá
}

function setMini(on) {
    on = false; // el reproductor ahora vive en su propia pantalla: no hay mini flotante
    if (on === mini) return;
    mini = on;
    if (on) el.player.style.height = el.frame.offsetHeight + "px"; // conserva el lugar en la página
    el.frame.classList.toggle("mini", on);
    if (!on) el.player.style.height = "";
    syncMini();
}

function observePlayer() {
    if (po) po.disconnect();
    return; // sin mini reproductor no hace falta observar el scroll
    if (!("IntersectionObserver" in window) || IS_TV) return;
    const stk = parseInt(getComputedStyle(document.documentElement).getPropertyValue("--stk")) || 0;
    po = new IntersectionObserver(
        ([e]) => {
            playerOut = !e.isIntersecting || e.intersectionRatio < 0.3;
            setMini(playerOut);
        },
        { rootMargin: `-${stk}px 0px 0px 0px`, threshold: [0, 0.3] }
    );
    po.observe(el.player);
}

function stopPlayback() {
    teardown();
    surface("none");
    state.current = null;
    setStatus("idle");
    el.info.classList.add("hidden");
    el.strip.classList.add("hidden");
    refreshActive();
    closeWatch();
}

$("mini-expand").onclick = () => {
    const stk = parseInt(getComputedStyle(document.documentElement).getPropertyValue("--stk")) || 0;
    window.scrollTo({ top: Math.max(0, el.player.getBoundingClientRect().top + window.scrollY - stk), behavior: "smooth" });
};
miniPlay.onclick = () => ctl.play.click();
$("mini-close").onclick = stopPlayback;
el.watchBack.onclick = stopPlayback;
el.video.addEventListener("play", syncMini);
el.video.addEventListener("pause", syncMini);
const fsMini = () => setMini(inFs() ? false : playerOut);
document.addEventListener("fullscreenchange", fsMini);
document.addEventListener("webkitfullscreenchange", fsMini);
window.addEventListener("resize", observePlayer);
window.addEventListener("load", observePlayer);
observePlayer();

// ---------- Inicio ----------
setStatus("idle");
setTab("home");
cargarCanales();
