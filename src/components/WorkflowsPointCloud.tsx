import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { LineMaterial, LineSegments2, LineSegmentsGeometry } from "three-stdlib";
import type { ListasOptions, WorkflowVideo } from "@/lib/cms";
import VideoPlayerModal from "./VideoPlayerModal";

/**
 * Nube de puntos de Workflows — versión 3D real.
 *
 * Eder pidió tres cosas sobre la versión anterior (2D, dos capas SVG):
 *
 * 1. "Que todas las líneas, aún las que no tienen puntos de video, estén
 *    interconectadas" y que haya "intermedios entre grises y negros" que
 *    le den tridimensionalidad — "incluso podrías hacerlo tridimensional,
 *    de modo que sea la realidad de la figura". Ahora la nube es un
 *    volumen 3D de verdad (three.js, ya usado en el resto del sitio): los
 *    puntos decorativos y los de video forman UNA sola red (árbol de
 *    expansión mínima + vecinos más cercanos, así ningún punto queda
 *    suelto), y el tono de cada línea y cada punto se calcula en cada
 *    cuadro según su distancia real a la cámara: negro adelante, gris
 *    claro atrás, con todos los intermedios.
 *
 * 2. "Que cada vez que se sume uno de estos puntos con videos queden lo
 *    más centrados posibles" — las posiciones de los videos se calculan
 *    para que su centro quede siempre en el origen, la cámara encuadra
 *    la nube completa y, al agregar o filtrar videos, los puntos se
 *    deslizan suavemente a su nueva posición.
 *
 * 3. Orden visual: al lado de cada video, su número de paso ("01") y el
 *    título, como texto suelto sin recuadro, en letra pequeña y delgada.
 *    Al hacer clic, el video se reproduce en primer plano dentro de la
 *    página (ver VideoPlayerModal.tsx).
 *
 * --- Inspiración tomada de otro proyecto (grafo 3D de Spinoza) ----------
 *
 * Eder pidió 4 cosas puntuales inspiradas en ese proyecto, dejando claro
 * que es solo inspiración, no un calco:
 *
 * 4. Zoom con scroll (acercar/alejar la cámara), sin que esto cambie el
 *    tamaño configurado de los puntos ni el grosor de las líneas — es
 *    pura cámara (dolly), los tamaños en mundo real se quedan igual.
 * 5. El meneo/inclinación suave de siempre se mantiene, pero ahora
 *    también se puede arrastrar con el mouse sobre espacio vacío para
 *    rotar la figura libremente (se acumula, no se resetea).
 * 6. Cualquier punto (decorativo o de video) se puede "agarrar" y
 *    arrastrar — sus vecinos en la red se estiran detrás de él como una
 *    tela elástica, y todo vuelve a su lugar al soltar.
 * 7. Al pasar o presionar un punto de video se resaltan sus enlaces
 *    directos (línea más gruesa, tono oscuro) y, además, los enlaces del
 *    recorrido (flowEdges) usan un estilo de línea distinto según el
 *    Nivel del video: Principiante = sólida, Intermedio = dashed,
 *    Avanzado = punteada — así el estilo de línea cuenta algo del
 *    contenido, no solo decora.
 */

type Vec3 = [number, number, number];

// --- Ajustes de la figura (todo en un solo lugar) -------------------------

const BG_POINT_COUNT = 64;
// Semiejes del volumen elipsoidal donde viven los puntos decorativos.
const CLOUD_RADII: Vec3 = [3.4, 2.15, 2.15];
const BG_NEIGHBORS = 2;
const VIDEO_NEIGHBORS = 3;

// La figura se mece despacio de un lado a otro (no da vueltas completas):
// así se aprecia que es 3D, pero el recorrido 01 → 02 → 03 se sigue
// leyendo de izquierda a derecha y las etiquetas no se enciman.
const SWAY_SPEED = 0.22; // rad/s de la oscilación
const SWAY_AMPLITUDE = 0.5; // rad (~29°) hacia cada lado
const MOUSE_TILT_X = 0.22; // rad
const MOUSE_TILT_Y = 0.35; // rad

// Rango de grises según profundidad (0 = adelante, 1 = atrás).
const MESH_TONE: [number, number] = [0.07, 0.86];
const VIDEO_TONE: [number, number] = [0.02, 0.45];
const LABEL_TONE: [number, number] = [0.07, 0.48];

// --- Color "neuronal" de los recorridos activos (pedido 11/12/2026) -------
// Eder: "quiero que en la nube de puntos se vea, digamos, como una
// conexión neuronal. Entonces quiero que este código de color sea el que
// tienen las conexiones que tengo activas en los filtros". Primero pidió
// #FFDF7E; luego (mismo día) mandó un segundo tono más saturado/anaranjado
// (#FFB806) y pidió usar ese. Antes los recorridos (flowEdges) usaban la
// misma gama de grises que la red general (FLOW_TONE); ahora usan este
// dorado, más oscuro hacia el fondo igual que antes se oscurecía el gris.
const FLOW_GOLD_NEAR: [number, number, number] = [1, 0.722, 0.024]; // #FFB806
const FLOW_GOLD_FAR: [number, number, number] = [0.5, 0.361, 0.012];

// --- "Luz" que recorre cada recorrido: intentada y retirada (11/12/2026) --
// Se probaron dos versiones (una esfera viajando por la línea, luego un
// brillo mezclado en el color por vértice de la línea, primero blanco y
// luego naranja #FF7000) pero Eder, viendo esta segunda versión en el
// sitio real: "Olvidalo, ni siquiera se ve, quitemoslo". Se quitó por
// completo — el código de ambos intentos queda en el historial de git
// (commits f5d1d51, 8b14bbd, 4362b5f, ce27dae) por si se retoma con otro
// enfoque más adelante. Los recorridos quedan solo con su color dorado
// fijo (FLOW_GOLD_NEAR/FAR), sin ninguna animación encima.

const BG_DOT_RADIUS = 0.024;
const NODE_IDLE_SIZE = 14;
const NODE_HOVER_SIZE = 84;
// Forma del punto de cada video según su Nivel (pedido 11/12/2026, ver el
// comentario grande junto a nivelKey): básico = círculo (como ya estaba),
// intermedio = triángulo, avanzado = cuadrado. Mismo tamaño idle/hover
// para los tres — lo único que cambia es la forma, no el tamaño.
type NodeShape = "circle" | "triangle" | "square";
const NODE_SHAPE_BY_NIVEL: Record<string, NodeShape> = {
  principiante: "circle",
  intermedio: "triangle",
  avanzado: "square",
};
function nodeShapeFor(nivel: string | undefined): NodeShape {
  return NODE_SHAPE_BY_NIVEL[nivelKey(nivel)] ?? "circle";
}

// --- Leyenda (panel izquierdo, pedido 11/12/2026) --------------------------
// Eder, viendo el sitio de referencia (grafo 3D de Spinoza, carpeta
// "CODIGO SPINOZA.zip" en 05_OTROS ARCHIVOS): quiere un cuadro a la
// izquierda que explique la simbología (forma del punto según Nivel) y
// qué significa cada Perfil de PC (A/B/C) — la misma info que ya vive en
// la pestaña "Listas" del CMS (ver fetchListas en cms.ts). El cuadro se
// puede esconder con una flechita (ver LegendPanel más abajo).
const NIVEL_LEGEND: { shape: NodeShape; label: string }[] = [
  { shape: "circle", label: "Principiante" },
  { shape: "triangle", label: "Intermedio" },
  { shape: "square", label: "Avanzado" },
];
// De más básico a más avanzado (mismo orden que PERFIL_ORDER en
// WorkflowsExplorer.tsx) — así la leyenda lista Perfil C primero, como ya
// se acostumbra en el resto de la página.
const PERFIL_LEGEND_ORDER = ["C", "B", "A"];
const LEGEND_WIDTH = 248;
const LEGEND_WIDTH_COMPACT = 208;
const LEGEND_COLLAPSED_WIDTH = 48;

const LABEL_MAX_CHARS = 40;
const LABEL_MAX_CHARS_COMPACT = 24;
// Por debajo de esta proporción ancho/alto (celular vertical) la figura
// se gira 90°: el recorrido baja de arriba hacia abajo (01 arriba) en vez
// de ir de izquierda a derecha, y así aprovecha la pantalla alta.
const VERTICAL_ASPECT = 0.85;
const CAMERA_FOV = 38;

// --- Alto del lienzo: que se adapte a la pantalla, no un % fijo -----------
// Eder, comparando con la página de referencia (grafo 3D de Spinoza):
// "en estela el límite no se adapta a la pantalla y en la página de
// ejemplo sí". Antes era un % fijo de la ventana (70vh) con un mínimo —
// en pantallas más altas que el título/filtros de arriba, eso dejaba un
// hueco en blanco antes del footer, sin llegar al borde real de la
// ventana. Ahora se mide cuánto espacio queda de verdad, desde donde
// arranca el lienzo hasta el borde inferior de la ventana, y el lienzo
// ocupa exactamente eso (con un piso mínimo para pantallas muy bajas).
const MIN_CANVAS_HEIGHT = 560;

// --- Zoom con scroll (pedido 4) --------------------------------------------
// Pura cámara: multiplica la distancia "de encuadre" que ya calculaba
// CameraRig. No toca BG_DOT_RADIUS, NODE_IDLE_SIZE ni el linewidth de las
// líneas — esos siguen definiendo el tamaño/grosor real, el zoom solo
// acerca o aleja la cámara (igual que acercarte una foto con la vista).
const ZOOM_MIN = 0.45; // más cerca
const ZOOM_MAX = 2.4; // más lejos
const ZOOM_WHEEL_SENSITIVITY = 0.0016;

// --- Rotación libre arrastrando (pedido 5) ---------------------------------
const DRAG_ROTATE_SENSITIVITY = 0.006; // rad por px arrastrado

// --- Arrastre elástico de un punto (pedido 6) ------------------------------
// Umbral en píxeles para "agarrar" un punto al presionar; más grande que
// el punto visual porque los dedos/el mouse no son tan precisos.
const GRAB_HIT_RADIUS_PX = 22;
// Movimiento mínimo (px) antes de considerar que fue un arrastre y no un
// clic — así un clic normal sobre un video (para reproducirlo) no se
// confunde con un intento de agarrarlo.
const DRAG_MOVE_THRESHOLD_PX = 5;
// Qué fracción del desplazamiento de un punto se "contagia" a sus
// vecinos directos en la red — más alto = se estira más lejos.
const STRETCH_PROPAGATION = 0.55;
// Qué tan rápido se relaja cada punto hacia su posición objetivo
// (propia posición de reposo + el estiramiento heredado de sus vecinos).
const RELAX_SPEED = 7;

// --- Nivel: antes patrón de guiones en la línea, ahora forma del punto ----
// Pedido 7 (histórico): Principiante=sólida, Intermedio=dashed,
// Avanzado=punteada en la línea del recorrido. Eder (11/12/2026): "quiero
// que eliminemos este sistema de momento y ahora diferenciemos los
// niveles de los videos en los mismos puntos... básico los mismos puntos
// que ya tenemos (círculo)... intermedio triángulos pequeñitos que se
// expanden... avanzado cuadraditos... del mismo tamaño del punto, pero
// que se hacen más grandes". El patrón de guiones se quitó (ver
// `flowLines`, una sola línea sólida); la forma por Nivel vive ahora en
// `VideoNodes` (ver NODE_SHAPE_BY_NIVEL más abajo).
function nivelKey(nivel: string | undefined): string {
  return (nivel || "").trim().toLowerCase();
}
const HIGHLIGHT_LINEWIDTH = 3.4;
const HIGHLIGHT_TONE = 0.03; // casi negro, dentro de la gama de grises actual

// --- Utilidades ------------------------------------------------------------

// PRNG determinístico: la nube decorativa sale siempre igual, no
// "tiembla" ni se reacomoda sola entre visitas.
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateBackground(): Vec3[] {
  const rand = mulberry32(20261117);
  const points: Vec3[] = [];
  while (points.length < BG_POINT_COUNT) {
    const x = rand() * 2 - 1;
    const y = rand() * 2 - 1;
    const z = rand() * 2 - 1;
    if (x * x + y * y + z * z > 1) continue;
    points.push([x * CLOUD_RADII[0], y * CLOUD_RADII[1], z * CLOUD_RADII[2]]);
  }
  return points;
}

const BACKGROUND_POINTS = generateBackground();

function dist2(a: Vec3, b: Vec3) {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
}

function edgeKey(a: number, b: number) {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

/** Título sin el prefijo del programa ("Arkio | …"). */
function cleanTitle(titulo: string): string {
  const parts = titulo.split(" | ");
  return (parts.length > 1 ? parts.slice(1).join(" | ") : titulo).trim();
}

/** Título limpio, cortado para la etiqueta (más corto en celular). */
function shortTitle(titulo: string, compact = false): string {
  const clean = cleanTitle(titulo);
  const max = compact ? LABEL_MAX_CHARS_COMPACT : LABEL_MAX_CHARS;
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

// --- Orden y posiciones de los videos -------------------------------------

/** Videos agrupados por Flujo y ordenados por Paso dentro de cada flujo. */
function orderVideos(videos: WorkflowVideo[]): WorkflowVideo[] {
  const byFlujo = new Map<string, WorkflowVideo[]>();
  for (const v of videos) {
    const list = byFlujo.get(v.flujo) ?? [];
    list.push(v);
    byFlujo.set(v.flujo, list);
  }
  const flows = Array.from(byFlujo.values()).map((list) =>
    [...list].sort((a, b) => a.paso - b.paso || a.id.localeCompare(b.id)),
  );
  flows.sort((a, b) => a[0].id.localeCompare(b[0].id));
  return flows.flat();
}

/**
 * Coloca los videos en orden a lo largo de una curva suave que atraviesa
 * la nube de izquierda a derecha (así el recorrido 01 → 02 → 03 se lee
 * en el mismo sentido que el texto), y después resta el centroide para
 * que el conjunto quede SIEMPRE centrado, sin importar cuántos haya.
 * Con muchos videos (más de 7) la curva se enrolla en espiral sobre una
 * esfera para no salirse del cuadro.
 */
function layoutVideos(ordered: WorkflowVideo[]): Map<string, Vec3> {
  const n = ordered.length;
  const raw: Vec3[] = [];
  if (n <= 7) {
    const spacing = n > 1 ? Math.min(2.3, 5.2 / (n - 1)) : 0;
    for (let i = 0; i < n; i++) {
      const angle = i * 1.9 + 0.6;
      raw.push([
        (i - (n - 1) / 2) * spacing,
        Math.sin(angle) * 0.75,
        Math.cos(angle) * 0.8,
      ]);
    }
  } else {
    const radius = 2.1;
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < n; i++) {
      const y = 1 - (i / (n - 1)) * 2;
      const r = Math.sqrt(1 - y * y);
      const theta = golden * i;
      raw.push([Math.cos(theta) * r * radius * 1.3, y * radius * 0.85, Math.sin(theta) * r * radius]);
    }
  }
  const c: Vec3 = [0, 0, 0];
  raw.forEach((p) => {
    c[0] += p[0] / n;
    c[1] += p[1] / n;
    c[2] += p[2] / n;
  });
  const out = new Map<string, Vec3>();
  ordered.forEach((v, i) => {
    out.set(v.id, [raw[i][0] - c[0], raw[i][1] - c[1], raw[i][2] - c[2]]);
  });
  return out;
}

type Topology = {
  /** Aristas de la red general (índices sobre [fondo..., videos...]). */
  meshEdges: [number, number][];
  /** Aristas del recorrido de cada flujo (paso a paso). */
  flowEdges: [number, number][];
};

/**
 * Una sola red para todos los puntos: un árbol de expansión mínima (Prim)
 * garantiza que ningún punto quede aislado, y los vecinos más cercanos de
 * cada punto le dan la textura triangulada. Las líneas del recorrido se
 * dibujan aparte, más gruesas y oscuras.
 */
function buildTopology(points: Vec3[], ordered: WorkflowVideo[], bgCount: number): Topology {
  const n = points.length;
  const seen = new Set<string>();
  const meshEdges: [number, number][] = [];
  const flowEdges: [number, number][] = [];

  for (let i = 1; i < ordered.length; i++) {
    if (ordered[i].flujo === ordered[i - 1].flujo) {
      const a = bgCount + i - 1;
      const b = bgCount + i;
      flowEdges.push([a, b]);
      seen.add(edgeKey(a, b));
    }
  }

  const add = (a: number, b: number) => {
    const key = edgeKey(a, b);
    if (a === b || seen.has(key)) return;
    seen.add(key);
    meshEdges.push([a, b]);
  };

  if (n > 1) {
    const inTree = new Array<boolean>(n).fill(false);
    const best = new Array<number>(n).fill(Infinity);
    const parent = new Array<number>(n).fill(-1);
    best[0] = 0;
    for (let k = 0; k < n; k++) {
      let u = -1;
      for (let i = 0; i < n; i++) {
        if (!inTree[i] && (u === -1 || best[i] < best[u])) u = i;
      }
      inTree[u] = true;
      if (parent[u] >= 0) add(parent[u], u);
      for (let v = 0; v < n; v++) {
        if (inTree[v]) continue;
        const d = dist2(points[u], points[v]);
        if (d < best[v]) {
          best[v] = d;
          parent[v] = u;
        }
      }
    }
  }

  points.forEach((p, i) => {
    const k = i >= bgCount ? VIDEO_NEIGHBORS : BG_NEIGHBORS;
    points
      .map((q, j) => ({ j, d: i === j ? Infinity : dist2(p, q) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, k)
      .forEach(({ j }) => add(i, j));
  });

  return { meshEdges, flowEdges };
}

/** Lista de adyacencia (vecinos directos) combinando red general + recorridos. */
function buildAdjacency(topology: Topology, n: number): number[][] {
  const adj: number[][] = Array.from({ length: n }, () => []);
  const addEdge = ([a, b]: [number, number]) => {
    adj[a].push(b);
    adj[b].push(a);
  };
  topology.meshEdges.forEach(addEdge);
  topology.flowEdges.forEach(addEdge);
  return adj;
}

// --- Etiquetas sin choques --------------------------------------------------

type ScreenNode = { id: string; x: number; y: number; refs: NodeRefs };
type Rect = { x0: number; y0: number; x1: number; y1: number };

const LABEL_GAP = 12; // px entre el punto y el texto
const LABEL_HEIGHT = 14;
const LABEL_SHIFT = 16; // px que sube o baja una etiqueta para esquivar otra

function overlaps(a: Rect, b: Rect) {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

/**
 * Coloca cada etiqueta (número + título) donde no tape a otra: primero
 * prueba a la derecha del punto, después a la izquierda, y si las dos
 * chocan, la sube o la baja un renglón. También evita salirse del borde.
 * Se recalcula en cada cuadro porque la figura se mueve.
 */
function placeLabels(nodes: ScreenNode[], hoveredId: string | null, width: number) {
  const placed: Rect[] = nodes.map((n) => ({ x0: n.x - 9, y0: n.y - 9, x1: n.x + 9, y1: n.y + 9 }));
  const sorted = [...nodes].sort((a, b) => a.x - b.x);
  for (const node of sorted) {
    const side = node.refs.side;
    if (!side || node.id === hoveredId) continue;
    const labelWidth = (side.firstElementChild as HTMLElement | null)?.offsetWidth ?? 200;
    const candidates: { dir: "left" | "right"; dy: number }[] = [
      { dir: "right", dy: 0 },
      { dir: "left", dy: 0 },
      { dir: "right", dy: LABEL_SHIFT },
      { dir: "right", dy: -LABEL_SHIFT },
      { dir: "left", dy: LABEL_SHIFT },
      { dir: "left", dy: -LABEL_SHIFT },
    ];
    let choice = candidates[0];
    let rect: Rect | null = null;
    for (const c of candidates) {
      const x0 = c.dir === "right" ? node.x + LABEL_GAP : node.x - LABEL_GAP - labelWidth;
      const r = { x0, x1: x0 + labelWidth, y0: node.y + c.dy - LABEL_HEIGHT / 2, y1: node.y + c.dy + LABEL_HEIGHT / 2 };
      const inside = r.x0 >= 4 && r.x1 <= width - 4;
      if (inside && !placed.some((p) => overlaps(p, r))) {
        choice = c;
        rect = r;
        break;
      }
    }
    if (!rect) {
      // Sin hueco libre: el lado con más espacio hasta el borde.
      choice = { dir: node.x > width / 2 ? "left" : "right", dy: 0 };
      const x0 = choice.dir === "right" ? node.x + LABEL_GAP : node.x - LABEL_GAP - labelWidth;
      rect = { x0, x1: x0 + labelWidth, y0: node.y - LABEL_HEIGHT / 2, y1: node.y + LABEL_HEIGHT / 2 };
    }
    placed.push(rect);
    if (side.dataset.side !== choice.dir) side.dataset.side = choice.dir;
    side.style.marginTop = `${choice.dy}px`;
  }
}

// --- Escena 3D ------------------------------------------------------------

type NodeRefs = {
  wrap: HTMLDivElement | null;
  dot: HTMLButtonElement | null;
  side: HTMLDivElement | null;
};

type NodeRegistry = React.MutableRefObject<Map<string, NodeRefs>>;

/** Estado del puntero compartido entre el contenedor (DOM) y la escena 3D. */
type PointerState = {
  mode: "idle" | "rotate" | "drag-point";
  downX: number;
  downY: number;
  curX: number;
  curY: number;
  moved: boolean;
  grabbedIndex: number; // -1 = ninguno
  grabStarted: boolean; // la escena ya capturó la posición inicial del punto agarrado
};

type SceneProps = {
  ordered: WorkflowVideo[];
  targets: Map<string, Vec3>;
  topology: Topology;
  hoveredId: string | null;
  nodeRefs: NodeRegistry;
  pointer: React.MutableRefObject<{ x: number; y: number }>;
  reducedMotion: boolean;
  zoomRef: React.MutableRefObject<number>;
  dragOffsetRef: React.MutableRefObject<{ x: number; y: number }>;
  pointerStateRef: React.MutableRefObject<PointerState>;
  screenPosRef: React.MutableRefObject<Float32Array>;
};

function CameraRig({ baseDistanceRef }: { baseDistanceRef: React.MutableRefObject<number> }) {
  const { camera, size } = useThree();
  useEffect(() => {
    const cam = camera as THREE.PerspectiveCamera;
    const aspect = size.width / Math.max(size.height, 1);
    const vHalf = THREE.MathUtils.degToRad(CAMERA_FOV / 2);
    const hHalf = Math.atan(Math.tan(vHalf) * aspect);
    // Encuadra la nube completa (con un poco de aire) tanto a lo ancho
    // como a lo alto — en celular manda el ancho, en escritorio el alto.
    const vertical = aspect < VERTICAL_ASPECT;
    const halfW = (vertical ? CLOUD_RADII[1] : CLOUD_RADII[0]) + 0.4;
    const halfH = (vertical ? CLOUD_RADII[0] : CLOUD_RADII[1]) + 0.45;
    const distForWidth = halfW / Math.tan(hHalf);
    const distForHeight = halfH / Math.tan(vHalf);
    const distance = Math.max(distForWidth, distForHeight) + CLOUD_RADII[2] * 0.3;
    cam.fov = CAMERA_FOV;
    // La distancia "de encuadre" ahora es solo la BASE: el zoom con
    // scroll la multiplica cada cuadro (ver useFrame de Scene). Por eso
    // acá ya no se fija cam.position directamente — el near/far sí se
    // calculan generosos para cubrir todo el rango de zoom posible.
    baseDistanceRef.current = distance;
    cam.position.set(0, 0, distance);
    cam.near = 0.05;
    cam.far = distance * ZOOM_MAX * 3;
    cam.lookAt(0, 0, 0);
    cam.updateProjectionMatrix();
  }, [camera, size, baseDistanceRef]);
  return null;
}

function Scene({
  ordered,
  targets,
  topology,
  hoveredId,
  nodeRefs,
  pointer,
  reducedMotion,
  zoomRef,
  dragOffsetRef,
  pointerStateRef,
  screenPosRef,
}: SceneProps) {
  const { size, camera } = useThree();
  const outerRef = useRef<THREE.Group>(null);
  const rootRef = useRef<THREE.Group>(null);
  const vertical = size.width / Math.max(size.height, 1) < VERTICAL_ASPECT;
  const dotsRef = useRef<THREE.InstancedMesh>(null);
  const swayClock = useRef(0);
  const tilt = useRef({ x: 0, y: 0 });
  const baseDistanceRef = useRef(12);
  const bgCount = BACKGROUND_POINTS.length;

  // --- Posiciones simuladas de TODOS los puntos (fondo + video) ----------
  // Lo que se "dibuja" cada cuadro es una mezcla de la posición de reposo
  // (el fondo nunca se mueve solo; los videos sí, cuando cambian los
  // filtros) y el estiramiento que le contagian sus vecinos si alguno se
  // arrastra. Los puntos de fondo se guardan en un arreglo por ÍNDICE
  // (su orden nunca cambia); los de video, en un Map por ID — así, si un
  // filtro cambia cuántos videos hay y el orden se recorre, cada video
  // conserva SU propia posición en vez de heredar por accidente la de
  // "lo que antes estaba en ese mismo índice" (el bug que tenía la
  // primera versión de este arrastre elástico).
  const bgSim = useRef<THREE.Vector3[]>(BACKGROUND_POINTS.map((p) => new THREE.Vector3(...p)));
  const videoSim = useRef(new Map<string, THREE.Vector3>());
  const adjacency = useRef<number[][]>([]);
  const grabWorldPos = useRef(new THREE.Vector3());
  const grabRight = useRef(new THREE.Vector3());
  const grabUp = useRef(new THREE.Vector3());
  const grabDistance = useRef(12);

  // Un video nuevo nace en el centro y se desliza a su lugar (igual que
  // antes); uno que desaparece del filtro se olvida.
  useEffect(() => {
    const map = videoSim.current;
    for (const id of Array.from(map.keys())) {
      if (!targets.has(id)) map.delete(id);
    }
    for (const id of targets.keys()) {
      if (!map.has(id)) map.set(id, new THREE.Vector3(0, 0, 0));
    }
  }, [targets]);

  useEffect(() => {
    adjacency.current = buildAdjacency(topology, bgCount + ordered.length);
  }, [topology, ordered.length, bgCount]);

  // Red general: un solo buffer de segmentos de 1 px con color por vértice.
  const meshLines = useMemo(() => {
    const count = topology.meshEdges.length * 2;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    const material = new THREE.LineBasicMaterial({ vertexColors: true });
    return new THREE.LineSegments(geometry, material);
  }, [topology]);

  // Recorrido de cada flujo: una sola línea sólida gruesa (dorada, ver
  // FLOW_GOLD_NEAR/FAR). Antes había 3 "baldes" con un patrón de guiones
  // distinto por Nivel (Principiante=sólida, Intermedio=dashed,
  // Avanzado=punteada); Eder pidió quitar ese sistema y diferenciar el
  // Nivel por la FORMA del punto en vez de por el estilo de la línea (ver
  // nodeShapeFor/NODE_SHAPE_BY_NIVEL en VideoNodes).
  const flowLines = useMemo(() => {
    const geometry = new LineSegmentsGeometry();
    const material = new LineMaterial({ linewidth: 2.2, vertexColors: true });
    return new LineSegments2(geometry, material);
  }, []);

  // Línea de resalte (enlaces directos del punto bajo el mouse/presionado)
  // — se dibuja ENCIMA de la línea normal de ese enlace, más gruesa y casi
  // negra, dentro de la misma gama de grises que ya se usa.
  const highlightLines = useMemo(() => {
    const geometry = new LineSegmentsGeometry();
    const material = new LineMaterial({ linewidth: HIGHLIGHT_LINEWIDTH, color: 0x0a0a0a });
    const obj = new LineSegments2(geometry, material);
    obj.renderOrder = 10;
    return obj;
  }, []);

  useEffect(() => () => {
    meshLines.geometry.dispose();
    (meshLines.material as THREE.Material).dispose();
  }, [meshLines]);

  useEffect(() => () => {
    flowLines.geometry.dispose();
    flowLines.material.dispose();
  }, [flowLines]);

  useEffect(() => () => {
    highlightLines.geometry.dispose();
    highlightLines.material.dispose();
  }, [highlightLines]);

  useEffect(() => {
    flowLines.material.resolution.set(size.width, size.height);
    highlightLines.material.resolution.set(size.width, size.height);
  }, [flowLines, highlightLines, size]);

  const scratch = useMemo(
    () => ({
      world: new THREE.Vector3(),
      ndc: new THREE.Vector3(),
      color: new THREE.Color(),
      matrix: new THREE.Matrix4(),
      disp: [] as THREE.Vector3[],
      avg: new THREE.Vector3(),
    }),
    [],
  );

  useFrame((_state, delta) => {
    const root = rootRef.current;
    if (!root) return;
    const dt = Math.min(delta, 0.05);
    const ps = pointerStateRef.current;

    // --- Zoom con scroll: pura cámara, nunca toca tamaños/grosores ----
    const cam = camera as THREE.PerspectiveCamera;
    cam.position.set(0, 0, baseDistanceRef.current * zoomRef.current);

    // --- Rotación: meneo/tilt pasivo de siempre + arrastre acumulado ---
    if (!reducedMotion && !hoveredId && ps.mode !== "rotate") swayClock.current += SWAY_SPEED * dt;
    const sway = Math.sin(swayClock.current) * SWAY_AMPLITUDE;
    const ease = 1 - Math.exp(-dt * 3);
    tilt.current.x += (pointer.current.y * MOUSE_TILT_X - tilt.current.x) * ease;
    tilt.current.y += (pointer.current.x * MOUSE_TILT_Y - tilt.current.y) * ease;
    root.rotation.set(
      tilt.current.x + dragOffsetRef.current.x,
      sway + tilt.current.y + dragOffsetRef.current.y,
      0,
    );
    (outerRef.current ?? root).updateMatrixWorld();

    // --- Posiciones de reposo y simuladas de este cuadro -----------------
    // Arreglos "planos" por índice, construidos de nuevo cada cuadro para
    // no reordenar nada a mano — pero los Vector3 de adentro SÍ son los
    // mismos objetos persistentes (bgSim.current / videoSim.current), así
    // que mutarlos acá abajo (sim[i].x += ...) sigue mutando el estado
    // real de cada punto, no una copia descartable.
    const rest: THREE.Vector3[] = BACKGROUND_POINTS.map((p) => scratch.world.set(p[0], p[1], p[2]).clone());
    // Copia superficial: el arreglo es nuevo, pero cada Vector3 adentro
    // sigue siendo el objeto persistente real (bgSim.current[i]) — si no
    // se copiara, el .push(...) de abajo iría agregando videos sin fin
    // al arreglo persistente de fondo en cada cuadro.
    const sim: THREE.Vector3[] = [...bgSim.current];
    ordered.forEach((v) => {
      const t = targets.get(v.id);
      if (t) rest.push(scratch.world.set(t[0], t[1], t[2]).clone());
      sim.push(videoSim.current.get(v.id) ?? new THREE.Vector3());
    });
    const n = sim.length;

    // --- Punto agarrado: se mueve con el puntero, en el plano de la
    // pantalla a su propia profundidad (no con un raycast a un plano
    // 3D explícito — más simple y suficientemente preciso para esto). --
    if (ps.mode === "drag-point" && ps.grabbedIndex >= 0 && ps.grabbedIndex < n) {
      const idx = ps.grabbedIndex;
      if (!ps.grabStarted) {
        root.localToWorld(grabWorldPos.current.copy(sim[idx]));
        camera.matrixWorld.extractBasis(grabRight.current, grabUp.current, scratch.world);
        grabDistance.current = grabWorldPos.current.distanceTo(camera.position);
        ps.grabStarted = true;
      }
      // px → unidades de mundo a la profundidad del punto (mismo criterio
      // que usa la perspectiva: más lejos, el mismo gesto mueve más).
      const vFov = THREE.MathUtils.degToRad((camera as THREE.PerspectiveCamera).fov);
      const worldPerPixel = (2 * Math.tan(vFov / 2) * grabDistance.current) / Math.max(size.height, 1);
      const dx = (ps.curX - ps.downX) * worldPerPixel;
      const dy = (ps.curY - ps.downY) * worldPerPixel;
      scratch.world
        .copy(grabWorldPos.current)
        .addScaledVector(grabRight.current, dx)
        .addScaledVector(grabUp.current, -dy);
      root.worldToLocal(scratch.world);
      sim[idx].copy(scratch.world);
    } else if (ps.grabStarted) {
      ps.grabStarted = false;
    }

    // --- Relajación elástica: cada punto (salvo el agarrado) se acerca
    // a su reposo + una fracción del estiramiento de sus vecinos. ------
    const disp = scratch.disp;
    disp.length = 0;
    for (let i = 0; i < n; i++) {
      const d = new THREE.Vector3().subVectors(sim[i], rest[i]);
      disp.push(d);
    }
    const relaxEase = 1 - Math.exp(-dt * RELAX_SPEED);
    const adj = adjacency.current;
    for (let i = 0; i < n; i++) {
      if (ps.mode === "drag-point" && i === ps.grabbedIndex) continue;
      const neighbors = adj[i];
      scratch.avg.set(0, 0, 0);
      if (neighbors && neighbors.length) {
        for (const j of neighbors) scratch.avg.add(disp[j]);
        scratch.avg.multiplyScalar(STRETCH_PROPAGATION / neighbors.length);
      }
      const targetX = rest[i].x + scratch.avg.x;
      const targetY = rest[i].y + scratch.avg.y;
      const targetZ = rest[i].z + scratch.avg.z;
      sim[i].x += (targetX - sim[i].x) * relaxEase;
      sim[i].y += (targetY - sim[i].y) * relaxEase;
      sim[i].z += (targetZ - sim[i].z) * relaxEase;
    }

    // Lista completa de puntos (fondo + videos) en coordenadas locales.
    const all = sim;

    // Profundidad real de cada punto → tono (0 = adelante, 1 = atrás).
    // Se normaliza contra el punto más cercano y el más lejano de ESTE
    // cuadro, así siempre se usa la escala completa de grises.
    const distances = all.map((p) => {
      scratch.world.copy(p).applyMatrix4(root.matrixWorld);
      return scratch.world.distanceTo(camera.position);
    });
    const dMin = Math.min(...distances);
    const dSpan = Math.max(Math.max(...distances) - dMin, 1e-6);
    const depth = distances.map((d) => (d - dMin) / dSpan);
    const tone = (range: [number, number], t: number) => range[0] + (range[1] - range[0]) * t;
    const toneColor = (
      near: [number, number, number],
      far: [number, number, number],
      t: number,
    ): [number, number, number] => [
      near[0] + (far[0] - near[0]) * t,
      near[1] + (far[1] - near[1]) * t,
      near[2] + (far[2] - near[2]) * t,
    ];

    // --- Enlaces directos del punto resaltado (hover) -------------------
    // Ojo: si hoveredId quedara "huérfano" (un video que ya no está en
    // `ordered`, p. ej. justo al cambiar un filtro), findIndex da -1 —
    // sin este chequeo, bgCount + (-1) apuntaría por error al último
    // punto decorativo en vez de "ninguno".
    const hoveredOrderedIndex = hoveredId ? ordered.findIndex((v) => v.id === hoveredId) : -1;
    const hoveredIndex = hoveredOrderedIndex >= 0 ? bgCount + hoveredOrderedIndex : -1;
    // Solo se resaltan los enlaces de RECORRIDO (flowEdges: video a video
    // del mismo flujo) — nunca los enlaces de la red general hacia puntos
    // decorativos, aunque sean vecinos cercanos en el espacio 3D. Eder:
    // "solamente deberían marcarse los enlaces a los videos relacionados,
    // el resto sí deben moverse pero no verse tan negros". adjacency.current
    // (red general + recorrido) se sigue usando para la física elástica más
    // abajo, pero NO para decidir qué se resalta.
    const highlightEdges: [number, number][] = [];
    const flowRelated = new Set<number>();
    if (hoveredIndex >= bgCount) {
      for (const [a, b] of topology.flowEdges) {
        if (a === hoveredIndex) {
          highlightEdges.push([a, b]);
          flowRelated.add(b);
        } else if (b === hoveredIndex) {
          highlightEdges.push([a, b]);
          flowRelated.add(a);
        }
      }
    }

    // Red general.
    const pos = meshLines.geometry.getAttribute("position") as THREE.BufferAttribute;
    const col = meshLines.geometry.getAttribute("color") as THREE.BufferAttribute;
    topology.meshEdges.forEach(([a, b], i) => {
      const pa = all[a];
      const pb = all[b];
      pos.setXYZ(i * 2, pa.x, pa.y, pa.z);
      pos.setXYZ(i * 2 + 1, pb.x, pb.y, pb.z);
      const ga = tone(MESH_TONE, depth[a]);
      const gb = tone(MESH_TONE, depth[b]);
      col.setXYZ(i * 2, ga, ga, ga);
      col.setXYZ(i * 2 + 1, gb, gb, gb);
    });
    pos.needsUpdate = true;
    col.needsUpdate = true;
    meshLines.geometry.computeBoundingSphere();

    // Recorridos (línea gruesa única, dorada).
    const flowP: number[] = [];
    const flowC: number[] = [];
    for (const [a, b] of topology.flowEdges) {
      const pa = all[a];
      const pb = all[b];
      flowP.push(pa.x, pa.y, pa.z, pb.x, pb.y, pb.z);
      const ca = toneColor(FLOW_GOLD_NEAR, FLOW_GOLD_FAR, depth[a]);
      const cb = toneColor(FLOW_GOLD_NEAR, FLOW_GOLD_FAR, depth[b]);
      flowC.push(ca[0], ca[1], ca[2], cb[0], cb[1], cb[2]);
    }
    if (flowP.length > 0) {
      flowLines.geometry.setPositions(flowP);
      flowLines.geometry.setColors(flowC);
      flowLines.computeLineDistances();
      // Three.js cachea en la geometría (_maxInstanceCount) cuántos
      // segmentos tenía la PRIMERA vez que se dibujó esta misma instancia
      // de LineSegmentsGeometry, y nunca lo vuelve a calcular aunque luego
      // le subamos más datos con setPositions — por eso un recorrido que
      // nace con 1 solo segmento (filtros por defecto) se queda pegado en
      // "dibujar solo 1" para siempre, aunque el filtro crezca a 2 o más y
      // los datos sí lleguen a la tarjeta gráfica. Bug real:
      // https://github.com/mrdoob/three.js/issues (ver WebGLGeometries de
      // three — solo fija ese número si viene undefined). Forzamos que se
      // recalcule cada cuadro borrando la marca cacheada, antes de que el
      // renderer la vuelva a fijar.
      delete (flowLines.geometry as unknown as { _maxInstanceCount?: number })._maxInstanceCount;
      flowLines.visible = true;
    } else {
      flowLines.visible = false;
    }

    // Resalte de enlaces del punto bajo el mouse.
    if (highlightEdges.length > 0) {
      const hp: number[] = [];
      for (const [a, b] of highlightEdges) {
        hp.push(all[a].x, all[a].y, all[a].z, all[b].x, all[b].y, all[b].z);
      }
      highlightLines.geometry.setPositions(hp);
      (highlightLines.material as LineMaterial).color.setScalar(HIGHLIGHT_TONE);
      // Mismo problema de caché que en el bloque de arriba (ver ese
      // comentario grande): un punto que primero se pasa el mouse con 1
      // solo enlace de recorrido y luego, en otro cuadro, resulta tener 2
      // (p. ej. un video de en medio con video antes y después), se queda
      // mostrando solo el primero sin esto.
      delete (highlightLines.geometry as unknown as { _maxInstanceCount?: number })._maxInstanceCount;
      highlightLines.visible = true;
    } else {
      highlightLines.visible = false;
    }

    // Puntos decorativos.
    const dots = dotsRef.current;
    if (dots) {
      for (let i = 0; i < bgCount; i++) {
        const p = all[i];
        const isNeighborOfHovered = flowRelated.has(i);
        const s = (1.15 - depth[i] * 0.5) * (isNeighborOfHovered ? 1.4 : 1);
        scratch.matrix.makeScale(s, s, s).setPosition(p.x, p.y, p.z);
        dots.setMatrixAt(i, scratch.matrix);
        const g = isNeighborOfHovered ? HIGHLIGHT_TONE : tone(MESH_TONE, depth[i]);
        dots.setColorAt(i, scratch.color.setRGB(g, g, g));
      }
      dots.instanceMatrix.needsUpdate = true;
      if (dots.instanceColor) dots.instanceColor.needsUpdate = true;
    }

    // Posiciones en pantalla de TODOS los puntos (para poder "agarrar"
    // cualquiera desde el manejador de puntero en el contenedor, que no
    // tiene acceso directo a la cámara/escena).
    const screenPos = screenPosRef.current;
    for (let i = 0; i < n && i * 2 + 1 < screenPos.length; i++) {
      scratch.ndc.copy(all[i]).applyMatrix4(root.matrixWorld).project(camera);
      screenPos[i * 2] = ((scratch.ndc.x + 1) / 2) * size.width;
      screenPos[i * 2 + 1] = ((1 - scratch.ndc.y) / 2) * size.height;
    }

    // Videos: el punto y su etiqueta son HTML normal (para que sean
    // botones reales con miniatura y texto nítido); acá se proyecta su
    // posición 3D a la pantalla en cada cuadro, junto con su tono según
    // la profundidad, el orden de apilado y de qué lado va la etiqueta
    // (hacia afuera de la figura, para no salirse del recuadro).
    const screen: ScreenNode[] = [];
    ordered.forEach((v, i) => {
      const refs = nodeRefs.current.get(v.id);
      if (!refs?.wrap) return;
      const idx = bgCount + i;
      const x = screenPos[idx * 2];
      const y = screenPos[idx * 2 + 1];
      const t = depth[idx];
      const related = idx === hoveredIndex || flowRelated.has(idx);
      refs.wrap.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
      refs.wrap.style.zIndex = v.id === hoveredId ? "40" : String(Math.round((1 - t) * 30) + 1);
      refs.wrap.style.visibility = "visible";
      if (refs.dot && v.id !== hoveredId) {
        const g = Math.round((related ? HIGHLIGHT_TONE : tone(VIDEO_TONE, t)) * 255);
        refs.dot.style.backgroundColor = `rgb(${g},${g},${g})`;
        refs.dot.style.borderColor = `rgb(${g},${g},${g})`;
      }
      if (refs.side) {
        const g = Math.round(tone(LABEL_TONE, t) * 255);
        refs.side.style.color = `rgb(${g},${g},${g})`;
        // El número de paso va "un poco más oscuro" que el título (pedido
        // explícito de Eder) — no solo más grueso (font-medium vs
        // font-light): una variable CSS aparte, un poco más oscura que el
        // color base, que el span del número usa en vez de heredar.
        const gNum = Math.max(0, g - 45);
        refs.side.style.setProperty("--step-color", `rgb(${gNum},${gNum},${gNum})`);
      }
      screen.push({ id: v.id, x, y, refs });
    });
    placeLabels(screen, hoveredId, size.width);
  });

  return (
    <>
      <CameraRig baseDistanceRef={baseDistanceRef} />
      <group ref={outerRef} rotation={[0, 0, vertical ? -Math.PI / 2 : 0]}>
      <group ref={rootRef}>
        <primitive object={meshLines} />
        <primitive object={flowLines} />
        <primitive object={highlightLines} />
        <instancedMesh ref={dotsRef} args={[undefined, undefined, bgCount]} frustumCulled={false}>
          <sphereGeometry args={[BG_DOT_RADIUS, 10, 10]} />
          <meshBasicMaterial />
        </instancedMesh>

      </group>
      </group>
    </>
  );
}

// --- Leyenda y panel de información del video (pedido 11/12/2026) ---------
// Eder, viendo el sitio de referencia (grafo 3D de Spinoza): "a la
// izquierda quiero que funcione a manera de tabla de simbología... a la
// derecha quiero que aparezca la información del video". Dos paneles en
// vidrio esmerilado (fondo transparente con blur, sin outline, esquinas
// redondeadas): el de la izquierda (LegendPanel) siempre visible, con una
// flechita para esconderlo hacia la izquierda; el de la derecha
// (VideoInfoPanel) solo aparece al hacer clic en un video, junto con el
// VideoPlayerModal — por eso se monta con un portal a document.body y un
// z-index más alto que el del modal (z-[100]): si no, el fondo oscuro del
// modal lo taparía por completo.

type GlassTone = "light" | "dark";

/**
 * Estilo "vidrio" (pedido 11/12/2026, segunda ronda — Eder mandó una
 * imagen de referencia: "me refería a un efecto similar a este, es como
 * si fuera un vidrio con blur", con un brillo diagonal y un canto que
 * capta luz). Gradiente diagonal + blur + un realce interno sutil que
 * simula el canto del vidrio (no es un borde de UI plano: es luz) + una
 * sombra suave para que el panel se sienta despegado de la página.
 */
function glassStyle(tone: GlassTone): React.CSSProperties {
  const light = tone === "light";
  // Eder (ronda 4): "la sombra del recuadro se corta y no se difumina" —
  // el panel vive muy cerca del borde de su contenedor (inset-y-4/left-3),
  // y una sombra grande (blur 60px) no tiene espacio para desvanecerse
  // antes de toparse con el overflow:hidden de un ancestro — por eso se
  // veía como un corte duro en vez de un degradado. Arreglo que pidió
  // él mismo: "ponle muy poca sombra y que no llegue al límite" — se
  // encoge mucho (blur/offset/spread bajos) para que quepa completa
  // dentro del margen disponible y nunca choque con ese borde. También
  // "sigue sin verse transparente": se vuelve a bajar bastante más la
  // opacidad del relleno (y de los realces), sin tocar el blur de 18px.
  return {
    background: light
      ? "linear-gradient(135deg, rgba(255,255,255,0.22) 0%, rgba(214,220,232,0.12) 55%, rgba(255,255,255,0.18) 100%)"
      : "linear-gradient(135deg, rgba(255,255,255,0.14) 0%, rgba(255,255,255,0.03) 55%, rgba(255,255,255,0.1) 100%)",
    backdropFilter: "blur(18px) saturate(160%)",
    WebkitBackdropFilter: "blur(18px) saturate(160%)",
    border: light ? "1px solid rgba(17,24,39,0.12)" : "1px solid rgba(255,255,255,0.16)",
    boxShadow: light
      ? "0 4px 10px -4px rgba(20,20,35,0.16), inset 0 1px 0 rgba(255,255,255,0.4), inset 0 -1px 0 rgba(170,178,200,0.12)"
      : "0 4px 10px -4px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.14), inset 0 -1px 0 rgba(255,255,255,0.03)",
  };
}

/** El brillo diagonal del vidrio (la franja clara que cruza el panel en la referencia de Eder). */
function GlassSheen({ tone }: { tone: GlassTone }) {
  // Sin mix-blend-mode: sobre un relleno casi blanco, "overlay" con un
  // degradado blanco no cambia casi nada (blanco sobre blanco). Un
  // degradado blanco normal (sin blend) sí se nota, con menos opacidad
  // en el panel claro (ya tiene poco contraste de por sí) que en el
  // oscuro. Opacidades bajadas junto con glassStyle (ronda 3) para que
  // el brillo no vuelva a tapar lo que hay detrás.
  const peak = tone === "light" ? 0.2 : 0.1;
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute inset-0"
      style={{
        background: `linear-gradient(118deg, transparent 25%, rgba(255,255,255,${peak}) 46%, transparent 67%)`,
      }}
    />
  );
}

/**
 * Tarjeta de vidrio reutilizable (LegendPanel y VideoInfoPanel). Separa el
 * efecto en 3 capas apiladas en vez de una sola:
 * 1. Capa de sombra (sin blur, sin recorte) — así el box-shadow no queda
 *    cortado por el overflow:hidden de la capa 2.
 * 2. Capa de relleno/blur con `overflow: hidden` — Eder (ronda 3): "abajo
 *    del cuadro se ven unas esquinas extrañas justo donde están
 *    redondeadas" es el bug conocido de Chrome/Safari donde
 *    backdrop-filter no se recorta bien a un border-radius; forzar
 *    overflow:hidden en la MISMA capa que tiene el blur es el arreglo.
 * 3. Capa de contenido (encima, transparente, con su propio scroll).
 */
function GlassCard({
  tone,
  width,
  className = "",
  children,
}: {
  tone: GlassTone;
  width: number | string;
  className?: string;
  children: React.ReactNode;
}) {
  const { boxShadow, ...fillStyle } = glassStyle(tone);
  return (
    <div className={`relative h-full ${className}`} style={{ width }}>
      <div className="pointer-events-none absolute inset-0 rounded-3xl" style={{ boxShadow }} />
      <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-3xl" style={fillStyle}>
        <GlassSheen tone={tone} />
      </div>
      <div className="relative h-full">{children}</div>
    </div>
  );
}

/** Icono pequeño de la forma de un punto (ver NODE_SHAPE_BY_NIVEL), para la leyenda y el panel de info. */
function ShapeIcon({
  shape,
  size = 10,
  className = "bg-neutral-900",
}: {
  shape: NodeShape;
  size?: number;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block shrink-0 ${className} ${shape === "circle" ? "rounded-full" : "rounded-none"}`}
      style={{
        width: size,
        height: size,
        ...(shape === "triangle" ? { clipPath: "polygon(50% 0%, 0% 100%, 100% 100%)" } : {}),
      }}
    />
  );
}

/**
 * Panel izquierdo: simbología (forma del punto según Nivel) + qué
 * significa cada Perfil de PC — mismo texto que ya vive en la pestaña
 * "Listas" del CMS (ver fetchListas en cms.ts), para no repetirlo a mano
 * acá. `listas` puede venir null mientras carga o si falló — en ese caso
 * se muestra solo la simbología de forma, sin la sección de Perfil de PC.
 */
function LegendPanel({
  listas,
  open,
  onToggle,
  compact,
}: {
  listas: ListasOptions | null;
  open: boolean;
  onToggle: () => void;
  compact: boolean;
}) {
  const perfilItems = useMemo(() => {
    const byCodigo = new Map((listas?.perfilPcInfo ?? []).map((p) => [p.codigo, p.descripcion]));
    const order = Array.from(new Set([...PERFIL_LEGEND_ORDER, ...byCodigo.keys()]));
    return order
      .filter((codigo) => byCodigo.has(codigo))
      .map((codigo) => ({ codigo, descripcion: byCodigo.get(codigo) as string }));
  }, [listas]);

  const width = compact ? LEGEND_WIDTH_COMPACT : LEGEND_WIDTH;

  // Eder (ronda 3): "la flecha para guardar el cuadro debe estar dentro
  // del cuadro" — antes la flecha era un botón separado al lado del
  // panel (con un hueco visible entre los dos, se veía flotando aparte).
  // Ahora es un solo GlassCard cuyo ancho anima entre LEGEND_COLLAPSED_WIDTH
  // y el ancho completo, con el botón de toggle siempre dentro de esa
  // misma tarjeta (arriba a la derecha) — así nunca hay un segundo
  // elemento flotando afuera, ni cuando está abierto ni cuando está
  // cerrado (la tarjeta angosta de 48px sigue mostrando el botón).
  return (
    <div className="pointer-events-none absolute inset-y-4 left-3 z-20 sm:inset-y-6 sm:left-4">
      <GlassCard
        tone="light"
        width={open ? width : LEGEND_COLLAPSED_WIDTH}
        className="pointer-events-auto text-neutral-900 transition-[width] duration-300 ease-out"
      >
        <button
          type="button"
          onClick={onToggle}
          aria-label={open ? "Ocultar la leyenda" : "Mostrar la leyenda"}
          aria-expanded={open}
          className="absolute right-2 top-2 z-10 flex h-8 w-8 items-center justify-center rounded-full text-neutral-400 transition-colors hover:bg-black/5 hover:text-neutral-700"
        >
          <svg
            viewBox="0 0 24 24"
            width="12"
            height="12"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            style={{ transform: open ? "rotate(180deg)" : "none" }}
          >
            <polyline points="9,6 15,12 9,18" />
          </svg>
        </button>

        <div
          className="flex h-full flex-col gap-5 overflow-y-auto p-5 pr-10 transition-opacity duration-200"
          style={{ opacity: open ? 1 : 0, pointerEvents: open ? "auto" : "none" }}
        >
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-neutral-400">
              Simbología
            </p>
            <ul className="mt-3 flex flex-col gap-2.5">
              {NIVEL_LEGEND.map((item) => (
                <li key={item.label} className="flex items-center gap-3">
                  <ShapeIcon shape={item.shape} />
                  <span className="font-sans text-[13px] text-neutral-700">{item.label}</span>
                </li>
              ))}
            </ul>
          </div>

          {perfilItems.length > 0 && (
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-neutral-400">
                Perfil de PC
              </p>
              <ul className="mt-3 flex flex-col gap-3">
                {perfilItems.map((item) => (
                  <li key={item.codigo}>
                    <p className="font-sans text-[13px] font-semibold text-neutral-800">
                      Perfil {item.codigo}
                    </p>
                    <p className="mt-0.5 font-sans text-xs leading-relaxed text-neutral-500">
                      {item.descripcion}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </GlassCard>
    </div>
  );
}

/**
 * Panel derecho: info del video activo + espacio para plantillas/archivos
 * descargables de ese paso (Eder: "acá mismo vamos a poder poner
 * información sobre el tutorial, plantillas o archivos descargables") —
 * la hoja CMS todavía no tiene una columna para eso, así que por ahora
 * muestra un aviso; agregar los enlaces reales es sumar una columna en
 * "Tutoriales" y leerla en cms.ts, el día que Eder tenga ese contenido.
 *
 * Solo aparece al hacer clic en un video (mismo gatillo que abre
 * VideoPlayerModal) — portal a document.body con z-[110], por encima del
 * fondo oscuro del modal (z-[100]). Oculto en pantallas angostas/medianas
 * (el modal centrado de 960px ya no deja espacio libre a los lados ahí).
 */
function VideoInfoPanel({ video }: { video: WorkflowVideo }) {
  const shape = nodeShapeFor(video.nivel);
  const meta = [video.programa, video.nivel, video.perfilPc ? `Perfil ${video.perfilPc}` : ""]
    .filter(Boolean)
    .join(" · ");

  return createPortal(
    <div className="pointer-events-none fixed inset-y-6 right-4 z-[110] hidden w-[300px] xl:flex 2xl:right-8">
      <GlassCard tone="dark" width="100%" className="pointer-events-auto text-white">
        <div className="flex h-full flex-col gap-5 overflow-y-auto p-6">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-white/50">
              Paso {pad2(video.paso)}
              {meta ? ` · ${meta}` : ""}
            </p>
            <h3 className="mt-2 flex items-start gap-2 font-display text-lg font-semibold leading-snug">
              <span className="mt-1.5">
                <ShapeIcon shape={shape} size={9} className="bg-white" />
              </span>
              {cleanTitle(video.titulo) || video.id}
            </h3>
            {video.duracionMin > 0 && (
              <p className="mt-1 font-sans text-xs text-white/50">{video.duracionMin} min</p>
            )}
          </div>

          {video.descripcion && (
            <p className="font-sans text-sm font-light leading-relaxed text-white/70">
              {video.descripcion}
            </p>
          )}

          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-white/50">
              Plantillas y archivos descargables
            </p>
            <p className="mt-2 font-sans text-xs leading-relaxed text-white/40">
              Próximamente vas a poder descargar acá las plantillas y los archivos de este paso.
            </p>
          </div>
        </div>
      </GlassCard>
    </div>,
    document.body,
  );
}

// --- Puntos de video (HTML encima del lienzo 3D) ----------------------------

function VideoNodes({
  ordered,
  hoveredId,
  setHoveredId,
  onOpen,
  nodeRefs,
  compact,
}: {
  ordered: WorkflowVideo[];
  compact: boolean;
  hoveredId: string | null;
  setHoveredId: (updater: (id: string | null) => string | null) => void;
  onOpen: (id: string) => void;
  nodeRefs: NodeRegistry;
}) {
  return (
    <div className="pointer-events-none absolute inset-0">
      {ordered.map((video) => {
        const isHovered = video.id === hoveredId;
        const nodeSize = isHovered ? NODE_HOVER_SIZE : NODE_IDLE_SIZE;
        const shape = nodeShapeFor(video.nivel);
        const register = (key: keyof NodeRefs) => (el: HTMLDivElement | HTMLButtonElement | null) => {
          const entry = nodeRefs.current.get(video.id) ?? { wrap: null, dot: null, side: null };
          nodeRefs.current.set(video.id, Object.assign(entry, { [key]: el }));
        };
        return (
          <div
            key={video.id}
            ref={register("wrap")}
            className="absolute left-0 top-0 h-0 w-0"
            // Oculto hasta el primer cuadro, que lo coloca en su lugar.
            style={{ visibility: "hidden" }}
          >
            <button
              ref={register("dot")}
              type="button"
              aria-label={`Reproducir paso ${pad2(video.paso)}: ${video.titulo}`}
              onMouseEnter={() => setHoveredId(() => video.id)}
              onMouseLeave={() => setHoveredId((id) => (id === video.id ? null : id))}
              onFocus={() => setHoveredId(() => video.id)}
              onBlur={() => setHoveredId((id) => (id === video.id ? null : id))}
              onClick={() => onOpen(video.id)}
              className={`pointer-events-auto absolute left-0 top-0 flex items-center justify-center overflow-hidden border-2 bg-neutral-900 shadow-[0_0_0_6px_rgba(0,0,0,0.05)] transition-[width,height] duration-300 ease-out ${shape === "circle" ? "rounded-full" : "rounded-none"}`}
              style={{
                width: nodeSize,
                height: nodeSize,
                transform: "translate(-50%, -50%)",
                // Triángulo: se recorta el botón entero (fondo, borde,
                // miniatura) a esta forma; círculo y cuadrado no necesitan
                // clip-path (border-radius o esquinas rectas ya alcanza).
                ...(shape === "triangle" ? { clipPath: "polygon(50% 0%, 0% 100%, 100% 100%)" } : {}),
                ...(isHovered ? { backgroundColor: "#0a0a0a", borderColor: "#0a0a0a" } : {}),
              }}
            >
              {isHovered && video.youtubeId && (
                <>
                  <img
                    src={`https://img.youtube.com/vi/${video.youtubeId}/hqdefault.jpg`}
                    alt=""
                    loading="lazy"
                    className="h-full w-full object-cover"
                  />
                  <span className="absolute inset-0 flex items-center justify-center bg-black/30">
                    <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden="true">
                      <polygon points="8,5 19,12 8,19" fill="white" />
                    </svg>
                  </span>
                </>
              )}
            </button>

            {/* Número + título: texto suelto, sin recuadro. data-side lo
                decide cada cuadro: la etiqueta va hacia afuera de la figura. */}
            <div
              ref={register("side")}
              data-side="right"
              className="group/side absolute top-0 -translate-y-1/2 data-[side=left]:right-0 data-[side=right]:left-0"
              style={{ color: "rgb(30,30,30)" }}
            >
              {!isHovered ? (
                <p className="flex items-baseline gap-2 whitespace-nowrap font-sans text-[11.5px] font-light leading-none tracking-[0.01em] [text-shadow:0_0_3px_#fff,0_0_3px_#fff,0_0_2px_#fff] group-data-[side=left]/side:-translate-x-[12px] group-data-[side=left]/side:flex-row-reverse group-data-[side=right]/side:translate-x-[12px]">
                  <span className="font-mono text-[11px] font-medium" style={{ color: "var(--step-color, currentColor)" }}>{pad2(video.paso)}</span>
                  <span>{shortTitle(video.titulo, compact)}</span>
                </p>
              ) : (
                <div className="relative isolate w-60 max-w-[55vw] font-sans text-neutral-900 group-data-[side=left]/side:-translate-x-[54px] group-data-[side=right]/side:translate-x-[54px]">
                  {/* Eder: "al ampliarse la descripción del video, no se lee
                      tan bien... que se mantenga sin burbuja detrás mientras
                      no me haya posicionado sobre él, pero que al
                      posicionarme, se ponga detrás una burbuja en blur, sin
                      bordes definidos." Esta capa solo existe en esta rama
                      (la del hover) — el texto suelto de abajo (!isHovered)
                      sigue sin nada detrás. El borde "sin definir" no es un
                      recuadro con esquinas redondeadas: es un degradado
                      radial usado como máscara (mask-image), así el blur
                      (y el tinte blanco) se desvanecen gradualmente hacia
                      afuera en vez de cortar en un borde recto. -z-10 +
                      "isolate" en el contenedor: que quede detrás del texto
                      de esta tarjeta, pero sin colarse detrás del resto de
                      la página (isolate le crea su propio contexto de
                      apilamiento). */}
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute -inset-5 -z-10"
                    style={{
                      backdropFilter: "blur(16px)",
                      WebkitBackdropFilter: "blur(16px)",
                      background:
                        "radial-gradient(ellipse at center, rgba(255,255,255,0.88) 40%, rgba(255,255,255,0) 100%)",
                      maskImage:
                        "radial-gradient(ellipse at center, black 40%, transparent 100%)",
                      WebkitMaskImage:
                        "radial-gradient(ellipse at center, black 40%, transparent 100%)",
                    }}
                  />
                  <p className="font-mono text-[10px] uppercase tracking-wide text-neutral-400">
                    Paso {pad2(video.paso)} · {video.programa}
                    {video.duracionMin > 0 ? ` · ${video.duracionMin} min` : ""}
                  </p>
                  <p className="mt-1 font-display text-sm font-semibold leading-snug">
                    {cleanTitle(video.titulo) || video.id}
                  </p>
                  {video.descripcion && (
                    <p className="mt-1 line-clamp-3 text-xs font-light leading-relaxed text-neutral-500">
                      {video.descripcion}
                    </p>
                  )}
                  <p className="mt-2 font-mono text-[10px] uppercase tracking-wide text-neutral-400">
                    Clic para reproducir
                  </p>
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// --- Componente principal --------------------------------------------------

function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

export default function WorkflowsPointCloud({
  videos,
  listas,
}: {
  videos: WorkflowVideo[];
  listas: ListasOptions | null;
}) {
  const [hoveredId, setHoveredIdState] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const nodeRefs = useRef(new Map<string, NodeRefs>());
  const containerRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const [canvasHeight, setCanvasHeight] = useState<number | null>(null);
  const [legendOpen, setLegendOpen] = useState(true);
  const reducedMotion = usePrefersReducedMotion();

  // --- Estado compartido para zoom / rotación / arrastre elástico -------
  const zoomRef = useRef(1);
  const dragOffsetRef = useRef({ x: 0, y: 0 });
  const suppressClickRef = useRef<Set<string>>(new Set());
  const pointerStateRef = useRef<PointerState>({
    mode: "idle",
    downX: 0,
    downY: 0,
    curX: 0,
    curY: 0,
    moved: false,
    grabbedIndex: -1,
    grabStarted: false,
  });
  // Se redimensiona cuando cambia la cantidad de puntos (ver más abajo).
  const screenPosRef = useRef(new Float32Array(0));

  const ordered = useMemo(() => orderVideos(videos), [videos]);
  const targets = useMemo(() => layoutVideos(ordered), [ordered]);
  const topology = useMemo(() => {
    const points: Vec3[] = [...BACKGROUND_POINTS, ...ordered.map((v) => targets.get(v.id) as Vec3)];
    return buildTopology(points, ordered, BACKGROUND_POINTS.length);
  }, [ordered, targets]);
  const activeVideo = useMemo(
    () => (activeId ? ordered.find((v) => v.id === activeId) ?? null : null),
    [activeId, ordered],
  );

  useEffect(() => {
    const n = BACKGROUND_POINTS.length + ordered.length;
    if (screenPosRef.current.length !== n * 2) screenPosRef.current = new Float32Array(n * 2);
  }, [ordered.length]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setCompact(entry.contentRect.width < 640);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Alto real disponible: desde donde arranca el lienzo hasta el borde
  // inferior de la ventana (no un % fijo — ver MIN_CANVAS_HEIGHT arriba).
  // Se recalcula en cada resize; getBoundingClientRect().top ya refleja
  // lo que mida el título/filtros de arriba, sin tener que adivinar su
  // alto a mano. useLayoutEffect (no useEffect): mide y aplica ANTES de
  // que el navegador pinte, así no se alcanza a ver un salto desde el
  // piso mínimo al alto real en la primera carga.
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const recalc = () => {
      const top = el.getBoundingClientRect().top;
      const available = window.innerHeight - top;
      setCanvasHeight(Math.max(available, MIN_CANVAS_HEIGHT));
    };
    recalc();
    window.addEventListener("resize", recalc);
    return () => window.removeEventListener("resize", recalc);
  }, []);

  // Zoom con scroll — se registra como listener NATIVO (no onWheel de
  // React) porque React marca los handlers de wheel como "passive": un
  // preventDefault() adentro de un onWheel de JSX no bloquea el scroll
  // de la página, y acá sí lo queremos bloquear mientras el puntero está
  // sobre la nube (si no, cada intento de hacer zoom también desplazaría
  // la página entera hacia arriba o abajo).
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = 1 + e.deltaY * ZOOM_WHEEL_SENSITIVITY;
      zoomRef.current = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoomRef.current * factor));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const setHoveredId = (updater: (id: string | null) => string | null) => setHoveredIdState(updater);

  function handleMouseMove(event: React.MouseEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    pointer.current = {
      x: (event.clientX - rect.left) / rect.width - 0.5,
      y: (event.clientY - rect.top) / rect.height - 0.5,
    };

    const ps = pointerStateRef.current;
    ps.curX = event.clientX;
    ps.curY = event.clientY;
    if (ps.mode === "idle") return;
    if (!ps.moved) {
      const totalDx = event.clientX - ps.downX;
      const totalDy = event.clientY - ps.downY;
      if (Math.hypot(totalDx, totalDy) > DRAG_MOVE_THRESHOLD_PX) ps.moved = true;
    }
    if (ps.mode === "rotate") {
      // Acumulativo: cada movimiento suma al ángulo ya acumulado (no se
      // resetea), así el "ligero movimiento" de siempre se sigue viendo
      // encima de lo que el usuario ya giró con el arrastre. movementX/Y
      // ya es el delta desde el mousemove anterior — no hay que
      // calcularlo a mano (y hacerlo a mano acá era, de hecho, un bug:
      // ps.curX ya se había sobrescrito arriba antes de usarlo).
      dragOffsetRef.current.y += (event.movementX || 0) * DRAG_ROTATE_SENSITIVITY;
      dragOffsetRef.current.x += (event.movementY || 0) * DRAG_ROTATE_SENSITIVITY;
    }
  }

  function findNearestPoint(x: number, y: number): number {
    const screen = screenPosRef.current;
    let best = -1;
    let bestDist = GRAB_HIT_RADIUS_PX;
    for (let i = 0; i * 2 + 1 < screen.length; i++) {
      const d = Math.hypot(screen[i * 2] - x, screen[i * 2 + 1] - y);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    return best;
  }

  function handlePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const localX = event.clientX - rect.left;
    const localY = event.clientY - rect.top;
    const hit = findNearestPoint(localX, localY);
    const ps = pointerStateRef.current;
    ps.downX = event.clientX;
    ps.downY = event.clientY;
    ps.curX = event.clientX;
    ps.curY = event.clientY;
    ps.moved = false;
    ps.grabStarted = false;
    if (hit >= 0) {
      ps.mode = "drag-point";
      ps.grabbedIndex = hit;
      const bgCount = BACKGROUND_POINTS.length;
      if (hit >= bgCount) {
        const video = ordered[hit - bgCount];
        if (video) {
          // Se marca como "posible clic suprimido" — si termina siendo un
          // arrastre real (ver handlePointerUp), no se abre el video.
          suppressClickRef.current.add(video.id);
        }
      }
    } else {
      ps.mode = "rotate";
      ps.grabbedIndex = -1;
    }
  }

  function handlePointerUp() {
    const ps = pointerStateRef.current;
    if (ps.mode === "drag-point" && ps.grabbedIndex >= 0) {
      const bgCount = BACKGROUND_POINTS.length;
      const video = ordered[ps.grabbedIndex - bgCount];
      // Si NO hubo arrastre real, fue un clic normal: se deja que el
      // onClick del botón abra el video como siempre (no se suprime).
      if (video && ps.moved) {
        // El clic sí se suprime — se limpia en un microtask para que el
        // propio evento "click" (que llega justo después de "pointerup")
        // ya lo vea puesto.
        setTimeout(() => suppressClickRef.current.delete(video.id), 0);
      } else if (video) {
        suppressClickRef.current.delete(video.id);
      }
    }
    ps.mode = "idle";
    ps.grabbedIndex = -1;
    ps.grabStarted = false;
  }

  return (
    <div
      ref={containerRef}
      onMouseMove={handleMouseMove}
      onMouseLeave={() => {
        pointer.current = { x: 0, y: 0 };
        setHoveredIdState(null);
      }}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerUp}
      className="relative w-full touch-none overflow-hidden"
      style={{ height: canvasHeight ?? MIN_CANVAS_HEIGHT }}
    >
      <Canvas
        frameloop={activeId ? "never" : "always"}
        dpr={[1, 1.75]}
        camera={{ fov: CAMERA_FOV, position: [0, 0, 12] }}
        // preserveDrawingBuffer: Eder: "al dar click a los videos salen
        // estas rayas al fondo antes de que se quiten" — al abrir el
        // reproductor, frameloop pasa a "never" (ver más abajo) para
        // pausar la nube detrás del modal. Por defecto WebGL puede
        // limpiar/descartar su buffer de dibujo justo después de
        // presentar un cuadro; si eso pasa en el mismo instante en que
        // se pausa, el `backdrop-filter: blur()` del modal (ver
        // VideoPlayerModal.tsx) termina muestreando un buffer a medio
        // limpiar — de ahí las rayas, que desaparecen apenas el
        // navegador logra una captura válida. preserveDrawingBuffer
        // conserva ese último cuadro completo, así el fondo que se ve
        // desenfocado detrás del video siempre es una imagen real y
        // estable, nunca basura de GPU a medio componer.
        gl={{ antialias: true, alpha: true, preserveDrawingBuffer: true }}
        style={{ position: "absolute", inset: 0 }}
      >
        <Scene
          ordered={ordered}
          targets={targets}
          topology={topology}
          hoveredId={hoveredId}
          nodeRefs={nodeRefs}
          pointer={pointer}
          reducedMotion={reducedMotion}
          zoomRef={zoomRef}
          dragOffsetRef={dragOffsetRef}
          pointerStateRef={pointerStateRef}
          screenPosRef={screenPosRef}
        />
      </Canvas>

      <VideoNodes
        ordered={ordered}
        compact={compact}
        hoveredId={hoveredId}
        setHoveredId={setHoveredId}
        onOpen={(id) => {
          if (suppressClickRef.current.has(id)) return;
          setHoveredIdState(null);
          setActiveId(id);
        }}
        nodeRefs={nodeRefs}
      />

      <LegendPanel
        listas={listas}
        open={legendOpen}
        onToggle={() => setLegendOpen((open) => !open)}
        compact={compact}
      />

      {videos.length === 0 && (
        <p className="pointer-events-none absolute inset-x-0 bottom-8 px-6 text-center font-sans text-sm text-neutral-400">
          Ningún video publicado coincide con estos filtros todavía.
        </p>
      )}

      {activeId && (
        <VideoPlayerModal
          videos={ordered}
          activeId={activeId}
          onChange={setActiveId}
          onClose={() => setActiveId(null)}
        />
      )}

      {activeVideo && <VideoInfoPanel video={activeVideo} />}
    </div>
  );
}
