// Farm GIS map on the bird's-eye photo (Leaflet, CRS.Simple, offline: no tile server). Map units are photo pixels
// (1658 x 949, about 2 m each). Fields are the outlines traced on the photo (fields.boundary, or the copy from /api/map
// when a page's own query only returns the old x/y/w/h box). The fields, land features and the page's own overlays
// (children: SVG in map units, MapMarker pins) are drawn in one SVG layer that Leaflet pans and zooms; labels keep a
// constant screen size. Base layers (photo, muted photo, dark plan), layer switches, a scale bar and the pointer
// position in metres; the 3D button opens the same map in three.js (FarmMap3D: extruded buildings, field plates, pins).
// The layer switches are Material UI radio buttons and check boxes.
import React, { createContext, DragEvent, MouseEvent, MutableRefObject, ReactElement, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import './leafletFix';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import Radio from '@mui/material/Radio';
import { api } from '../api';
import FarmMap3D, { FarmModel, Feature3D, Field3D, Marker3D, Road3D } from './FarmMap3D';

/* eslint-disable @typescript-eslint/no-explicit-any */
// Coordinates are photo units (1658 x 949).
export type Point = [number, number];
/** a field as the pages load it: its own outline (boundary "x,y;x,y;...") or the old x/y/w/h box, plus the page's columns */
export interface MapField { id: number; x?: number; y?: number; w?: number; h?: number; boundary?: string | null; [k: string]: any }
export interface LegendItem { color: string; label: ReactNode; shape?: 'circle' }
/** /api/map: the traced fields, land features, roads, the photo and the 3D model */
export interface MapInfo {
  fields: Array<{ id: number; points: Point[]; [k: string]: any }>;
  fieldsById: Record<number, { points: Point[] }>;
  features: Feature3D[];
  roads?: Road3D[];
  image?: string;
  meters_per_unit?: number | string;
  model?: string;
  [k: string]: any;
}
/* eslint-enable @typescript-eslint/no-explicit-any */
export interface Box { x: number; y: number; w: number; h: number }
export interface FieldShape { points: Point[]; cx: number; cy: number; box: Box; path: string }
/** a MapMarker pin as the 3D scene shows it */
interface MarkerEntry { x: number; y: number; color: string; title?: string; label: string; click: MutableRefObject<(() => void) | undefined> }
type Register = (entry: MarkerEntry) => () => void;
/** what overlays read from the map: k = map units per screen pixel, the map data, 2D or 3D */
export interface MapView { k: number; info: MapInfo | null; mode: '2d' | '3d'; register: Register | null }

export const VIEW_W = 1658;
export const VIEW_H = 949;
export const MAP_IMAGE = '/images/farm-aerial.jpg?v=20261214';

export const STATUS_COLORS: Record<string, string> = { normal: '#5cb85c', abnormal: '#d64545', harvest: '#f2c230', disease: '#d64545', pest: '#f2c230' };

// ---------------------------------------------------------------- shared map data (/api/map, loaded once)
let mapPromise: Promise<MapInfo> | null = null;
let mapCache: MapInfo | null = null;
export function loadMapInfo(force?: boolean): Promise<MapInfo> {
  if (!mapPromise || force) {
    mapPromise = api<MapInfo>('/map').then((m) => {
      m.fieldsById = {};
      m.fields.forEach((f) => { m.fieldsById[f.id] = f; });
      mapCache = m;
      return m;
    }).catch((e) => { mapPromise = null; throw e; });
  }
  return mapPromise;
}
export function useMapInfo(): MapInfo | null {
  const [info, setInfo] = useState<MapInfo | null>(mapCache);
  useEffect(() => {
    let alive = true;
    if (!mapCache) loadMapInfo().then((m) => alive && setInfo(m)).catch(() => {});
    return () => { alive = false; };
  }, []);
  return info;
}

// the 3D model built from the photo (server/tools/farm_model.py), loaded once when a 3D view opens
let modelPromise: Promise<FarmModel | null> | null = null;
function loadModel(url: string): Promise<FarmModel | null> {
  if (!modelPromise) modelPromise = fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => { modelPromise = null; return null; });
  return modelPromise;
}
// follows the dark scheme class that ModuleShell puts on <html>
function useDarkDoc(): boolean {
  const get = () => typeof document !== 'undefined' && document.documentElement.classList.contains('sf-dark');
  const [dark, setDark] = useState(get);
  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return undefined;
    const mo = new MutationObserver(() => setDark(get()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => mo.disconnect();
  }, []);
  return dark;
}

// ---------------------------------------------------------------- geometry helpers
export function parsePoints(text: string | Point[] | null | undefined): Point[] | null {
  if (!text) return null;
  if (Array.isArray(text)) return text;
  const pts = String(text).split(';').map((p) => p.split(',').map(Number) as Point).filter((p) => p.length === 2 && !isNaN(p[0]) && !isNaN(p[1]));
  return pts.length ? pts : null;
}
export function centroid(pts: Point[]): Point {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % pts.length];
    const c = x0 * y1 - x1 * y0;
    a += c; cx += (x0 + x1) * c; cy += (y0 + y1) * c;
  }
  if (Math.abs(a) < 1e-9) {
    return [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
  }
  return [cx / (3 * a), cy / (3 * a)];
}
export function bbox(pts: Point[]): Box {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}
// Field outline, centre and box: own boundary > /api/map copy > legacy rectangle.
export function fieldShape(f: MapField, info: MapInfo | null): FieldShape | null {
  let pts: Point[] | null | undefined = parsePoints(f.boundary) || (info && info.fieldsById[f.id] && info.fieldsById[f.id].points);
  if (!pts) { const x = f.x as number, y = f.y as number, w = f.w as number, h = f.h as number; pts = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]; }
  // no outline yet (the map data is still loading) and no rectangle: nothing to draw
  if (pts.some((p) => !isFinite(p[0]) || !isFinite(p[1]))) return null;
  const [cx, cy] = centroid(pts);
  return { points: pts, cx, cy, box: bbox(pts), path: pts.map((p) => p.join(',')).join(' ') };
}
// A part of a quad field (TL, TR, BR, BL) from u0 to u1 along its long side - for "harvested share" overlays.
export function subQuad(pts: Point[], u0: number, u1: number): Point[] {
  if (pts.length !== 4) return pts;
  const lerp = (a: Point, b: Point, t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const [tl, tr, br, bl] = pts;
  const wide = Math.hypot(tr[0] - tl[0], tr[1] - tl[1]) >= Math.hypot(bl[0] - tl[0], bl[1] - tl[1]);
  if (wide) return [lerp(tl, tr, u0), lerp(tl, tr, u1), lerp(bl, br, u1), lerp(bl, br, u0)];
  return [lerp(tl, bl, u0), lerp(tr, br, u0), lerp(tr, br, u1), lerp(tl, bl, u1)];
}

// Overlays can read the current zoom: k = map units per screen pixel (multiply a pixel size by k). In the 3D view
// mode is '3d' and MapMarker pins register themselves with the scene instead of drawing SVG.
const MapContext = createContext<MapView>({ k: 1, info: null, mode: '2d', register: null });
export function useMapView(): MapView { return useContext(MapContext); }

const FEATURE_STYLE: Record<string, { stroke: string; fill: string }> = {
  building: { stroke: '#f4f1e8', fill: 'rgba(244,241,232,.12)' },
  settlement: { stroke: '#f4f1e8', fill: 'rgba(244,241,232,.08)' },
  greenhouse: { stroke: '#e8f6ff', fill: 'rgba(232,246,255,.15)' },
  livestock: { stroke: '#f6dfb3', fill: 'rgba(246,223,179,.1)' },
  orchard: { stroke: '#c8f0b0', fill: 'rgba(200,240,176,.08)' },
  water: { stroke: '#a6dcff', fill: 'rgba(166,220,255,.15)' },
  parcel: { stroke: 'rgba(255,255,255,.55)', fill: 'none' }
};

// latLng = [y, x]: y grows southwards like the photo rows
const CRS = L.extend({}, L.CRS.Simple, { transformation: new L.Transformation(1, 0, 1, 0) });
const BOUNDS = L.latLngBounds([0, 0], [VIEW_H, VIEW_W]);
const SVG_NS = 'http://www.w3.org/2000/svg';
const BASES: Array<[string, string]> = [['photo', 'Photo'], ['muted', 'Muted photo'], ['plan', 'Dark plan']];
const BASE_KEY = 'sf.map.base';
function readBase(): string {
  try { const v = window.localStorage.getItem(BASE_KEY); return v && BASES.some((b) => b[0] === v) ? v : 'photo'; } catch (e) { return 'photo'; }
}
// a round scale-bar length (1, 2 or 5 x 10^n metres) close to `target` metres
function niceMetres(target: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(target, 1e-6))));
  const n = target / p;
  return (n >= 5 ? 5 : n >= 2 ? 2 : 1) * p;
}
const fmtM = (m: number): string => (m >= 1000 ? (m / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' km' : Math.round(m).toLocaleString() + ' m');
// the layer switches: as compact as the native inputs were
const LAYER_SX = { m: 0, '& .MuiFormControlLabel-label': { fontSize: 'inherit' } };
const LAYER_INPUT_SX = { p: 0.25 };
const textOf = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');

export interface FarmMapProps<F extends MapField = MapField> {
  fields?: F[];
  fillFor?: (f: F) => string | null | undefined;
  labelFor?: (f: F) => ReactNode | ReactNode[];
  subFor?: (f: F) => ReactNode;
  onFieldClick?: (f: F) => void;
  selectedId?: number | null;
  legend?: LegendItem[];
  children?: ReactNode;
  onFieldDragOver?: (f: F, e: DragEvent<SVGGElement>) => void;
  onFieldDrop?: (f: F, e: DragEvent<SVGGElement>) => void;
  /** extra SVG of a field: its shape and k (map units per screen pixel) */
  renderFieldExtra?: (f: F, shape: FieldShape, k: number) => ReactNode;
  height?: number | string;
  fieldOpacity?: number;
  showFeatures?: boolean;
  featureLabels?: boolean;
  initialView?: { x: number; y: number; w: number };
  onMapClick?: (p: Point, e: MouseEvent<SVGGElement>) => void;
  toolbar?: ReactNode;
  showLabels?: boolean;
}

export default function FarmMap<F extends MapField = MapField>({ fields = [], fillFor, labelFor, subFor, onFieldClick, selectedId, legend, children,
  onFieldDragOver, onFieldDrop, renderFieldExtra, height, fieldOpacity = 0.5, showFeatures = true, featureLabels = true,
  initialView, onMapClick, toolbar, showLabels = true }: FarmMapProps<F>): ReactElement {
  const info = useMapInfo();
  const wrapRef = useRef<HTMLDivElement>(null);
  const elRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const photoRef = useRef<L.ImageOverlay | null>(null);
  const [svgEl] = useState(() => document.createElementNS(SVG_NS, 'svg') as SVGSVGElement);
  const [ready, setReady] = useState(false);
  const [zoom, setZoom] = useState(-1);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hover, setHover] = useState<number | null>(null);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [mode, setMode] = useState<'2d' | '3d'>('2d');
  const [base, setBaseState] = useState(readBase);
  const [layersOpen, setLayersOpen] = useState(false);
  const [showF, setShowF] = useState(showFeatures);
  const [showL, setShowL] = useState(showLabels);
  const [spin, setSpin] = useState(false);
  const [reset3d, setReset3d] = useState(0);
  const [model, setModel] = useState<FarmModel | null>(null);
  const darkDoc = useDarkDoc();
  const dragging = useRef(false);
  const fitted = useRef(false);
  useEffect(() => { setShowF(showFeatures); }, [showFeatures]);
  useEffect(() => { setShowL(showLabels); }, [showLabels]);
  const setBase = (b: string) => { setBaseState(b); try { window.localStorage.setItem(BASE_KEY, b); } catch (e) { /* private mode */ } };

  const image = (info && info.image) || MAP_IMAGE;
  const mpu = (info && Number(info.meters_per_unit)) || 2;
  const k = Math.pow(2, -zoom); // map units per screen pixel

  // size: the photo's aspect ratio at the available width, capped by `height`. In a panel shown full screen or
  // given its own height (panelTools), the map fills the height the panel body has left instead.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return undefined;
    const panel = el.closest('.panel');
    const fillHeight = () => {
      const body = el.closest('.panel-full > .panel-body, .panel-sized > .panel-body');
      if (!body) return 0;
      let top: HTMLElement = el;
      while (top.parentElement && top.parentElement !== body) top = top.parentElement;
      let after = 0;
      for (let n = top.nextElementSibling as HTMLElement | null; n; n = n.nextElementSibling as HTMLElement | null) after += n.offsetHeight + 8;
      const pad = parseFloat(getComputedStyle(body).paddingBottom) || 0;
      return body.getBoundingClientRect().bottom - el.getBoundingClientRect().top - pad - after;
    };
    const measure = () => {
      const w = el.clientWidth || 900;
      const fill = fillHeight();
      let h: number;
      if (fill > 0) h = Math.round(Math.max(240, fill));
      else {
        const aspect = w * VIEW_H / VIEW_W;
        const cap = typeof height === 'number' ? height : parseFloat(height || '') || Infinity;
        h = Math.round(Math.max(200, Math.min(aspect, cap)));
      }
      setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    // the panel going full screen or getting its own height changes its class and its size
    let mo: MutationObserver | null = null;
    if (panel) {
      ro.observe(panel);
      mo = new MutationObserver(measure);
      mo.observe(panel, { attributes: true, attributeFilter: ['class', 'style'] });
    }
    return () => { ro.disconnect(); if (mo) mo.disconnect(); };
  }, [height]);

  // the Leaflet map (2D mode only)
  useEffect(() => {
    if (mode !== '2d' || !elRef.current) return undefined;
    const m = L.map(elRef.current, { crs: CRS, zoomControl: false, attributionControl: false, zoomSnap: 0, zoomDelta: 0.5,
      wheelPxPerZoomLevel: 120, maxBoundsViscosity: 1, minZoom: -4, maxZoom: 4, inertia: true, fadeAnimation: true });
    m.createPane('photo').style.zIndex = '250';
    photoRef.current = L.imageOverlay(image, BOUNDS, { pane: 'photo', className: 'fm-photo' }).addTo(m);
    svgEl.setAttribute('viewBox', `0 0 ${VIEW_W} ${VIEW_H}`);
    svgEl.setAttribute('preserveAspectRatio', 'none');
    svgEl.setAttribute('class', 'farm-map');
    svgEl.setAttribute('role', 'img');
    svgEl.setAttribute('aria-label', "Farm map on the bird's-eye photo");
    L.svgOverlay(svgEl, BOUNDS, { interactive: true }).addTo(m);
    m.fitBounds(BOUNDS, { animate: false });
    const onZoom = () => setZoom(m.getZoom());
    m.on('zoom', onZoom);
    m.on('dragstart', () => { dragging.current = true; });
    m.on('dragend', () => { setTimeout(() => { dragging.current = false; }, 80); });
    let raf = 0;
    m.on('mousemove', (e: L.LeafletMouseEvent) => {
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; setCursor([e.latlng.lng, e.latlng.lat]); });
    });
    m.on('mouseout', () => setCursor(null));
    // HTML5-draggable overlay items must not pan the map
    const stopPan = (e: Event) => {
      const t = e.target as Element | null;
      if (!(t && t.closest && t.closest('[draggable="true"]'))) return;
      m.dragging.disable();
      const on = () => { m.dragging.enable(); window.removeEventListener('mouseup', on); window.removeEventListener('touchend', on); };
      window.addEventListener('mouseup', on);
      window.addEventListener('touchend', on);
    };
    svgEl.addEventListener('mousedown', stopPan, true);
    svgEl.addEventListener('touchstart', stopPan, true);
    mapRef.current = m;
    fitted.current = false;
    setZoom(m.getZoom());
    setReady(true);
    return () => {
      svgEl.removeEventListener('mousedown', stopPan, true);
      svgEl.removeEventListener('touchstart', stopPan, true);
      if (raf) cancelAnimationFrame(raf);
      m.remove();
      mapRef.current = null;
      setReady(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, svgEl]);

  useEffect(() => { if (photoRef.current) photoRef.current.setUrl(image); }, [image, ready]);

  // follow the container size: the smallest zoom shows the whole farm; the first fit uses initialView
  const viewKey = initialView ? [initialView.x, initialView.y, initialView.w].join(',') : '';
  useEffect(() => {
    const m = mapRef.current;
    if (!m || !size.w) return;
    m.invalidateSize({ animate: false });
    // the photo always fills the frame (no empty bands): the smallest zoom covers the container
    const minZ = m.getBoundsZoom(BOUNDS, true);
    m.setMinZoom(minZ);
    m.setMaxZoom(minZ + 3.6);
    m.setMaxBounds(BOUNDS);
    if (!fitted.current) {
      fitted.current = true;
      if (initialView) {
        const w = Math.min(VIEW_W, Math.max(VIEW_W / 12, initialView.w));
        const h = w * VIEW_H / VIEW_W;
        m.fitBounds(L.latLngBounds([initialView.y, initialView.x], [initialView.y + h, initialView.x + w]), { animate: false });
        if (m.getZoom() < minZ) m.setZoom(minZ, { animate: false });
      } else {
        m.setView(BOUNDS.getCenter(), minZ, { animate: false });
      }
    } else if (m.getZoom() < minZ) {
      m.setZoom(minZ, { animate: false });
    }
    setZoom(m.getZoom());
  }, [size, ready, viewKey, initialView]);

  useEffect(() => { svgEl.style.setProperty('--k', String(k)); }, [k, svgEl]);

  const zoomBy = (d: number) => { const m = mapRef.current; if (m) m.setZoom(m.getZoom() + d); };
  const fitAll = () => { const m = mapRef.current; if (m) m.flyTo(BOUNDS.getCenter(), m.getMinZoom(), { duration: 0.6 }); else setReset3d((x) => x + 1); };

  // MapMarker pins in the 3D view
  const markers = useRef(new Map<number, MarkerEntry>());
  const seq = useRef(0);
  const [markerVersion, setMarkerVersion] = useState(0);
  const register = useCallback((entry: MarkerEntry) => {
    const key = ++seq.current;
    markers.current.set(key, entry);
    setMarkerVersion((v) => v + 1);
    return () => { markers.current.delete(key); setMarkerVersion((v) => v + 1); };
  }, []);
  const markerList = useMemo((): Marker3D[] => (markerVersion >= 0 ? Array.from(markers.current.entries()).map(([key, e]) => ({ key, x: e.x, y: e.y, color: e.color, title: e.title,
    label: e.label, onClick: e.click.current ? () => { if (e.click.current) e.click.current(); } : undefined })) : []), [markerVersion]);

  const wasDrag = () => dragging.current;
  const shapes = useMemo(() => fields.map((f) => ({ f, s: fieldShape(f, info) })).filter((x): x is { f: F; s: FieldShape } => x.s !== null), [fields, info]);
  const fs = 12 * k; // label font size in map units = 12 px on screen
  const hoverField = hover && shapes.find((x) => x.f.id === hover);
  const ctx = useMemo((): MapView => ({ k, info, mode, register }), [k, info, mode, register]);

  // the 3D scene's data: only rebuilt when ids, colours, labels or the selection change
  const f3 = useRef<{ sig: string | null; val: Field3D[] }>({ sig: null, val: [] });
  if (mode === '3d') {
    const arr = shapes.map(({ f, s }): Field3D => {
      const lines = labelFor ? ([] as ReactNode[]).concat(labelFor(f)) : [f.soil_no];
      return { id: f.id, points: s.points, color: (fillFor && fillFor(f)) || '#7cc47c', label: textOf(lines[0]) || textOf(f.soil_no),
        detail: [], selected: selectedId === f.id };
    });
    const sig = arr.map((x) => x.id + ':' + x.color + ':' + x.label + ':' + (x.selected ? 1 : 0) + ':' + x.points.length).join('|');
    if (sig !== f3.current.sig) f3.current = { sig, val: arr };
  }
  const features3 = useMemo((): Feature3D[] => (info ? info.features : []), [info]);
  const roads3 = useMemo((): Road3D[] => (info && info.roads) || [], [info]);
  const modelUrl = (info && info.model) || '/images/farm-model.json?v=20261214';
  useEffect(() => {
    if (mode !== '3d' || model) return undefined;
    let alive = true;
    loadModel(modelUrl).then((m) => { if (alive && m) setModel(m); });
    return () => { alive = false; };
  }, [mode, model, modelUrl]);

  const overlay = (
    <g onClick={onMapClick ? (e) => { const m = mapRef.current; if (!wasDrag() && m) { const ll = m.mouseEventToLatLng(e.nativeEvent); onMapClick([ll.lng, ll.lat], e); } } : undefined}>
      {onMapClick && <rect x="0" y="0" width={VIEW_W} height={VIEW_H} fill="transparent" />}
      {showF && info && info.features.map((ft) => {
        if (ft.points.length < 3) return null;
        const st = FEATURE_STYLE[ft.kind] || FEATURE_STYLE.parcel;
        return (
          <polygon key={ft.code} points={ft.points.map((p) => p.join(',')).join(' ')} fill={st.fill} stroke={st.stroke}
            strokeWidth={ft.kind === 'parcel' ? 0.8 * k : 1.2 * k} strokeDasharray={ft.kind === 'parcel' ? `${3 * k} ${3 * k}` : undefined}
            style={{ pointerEvents: 'none' }} />
        );
      })}
      {showF && featureLabels && info && info.features.filter((ft) => ft.kind !== 'parcel' && ft.points.length >= 3).map((ft) => {
        const bb = bbox(ft.points);
        if (bb.w / k < ft.name.length * 6.5 && bb.w / k < 120) return null; // too small on screen at this zoom: name shows on zoom in
        const [cx, cy] = centroid(ft.points);
        return <text key={ft.code} x={cx} y={cy} textAnchor="middle" className="feature-lbl" style={{ fontSize: 11 * k }}>{ft.name}</text>;
      })}
      {shapes.map(({ f, s }) => {
        const lines = labelFor ? ([] as ReactNode[]).concat(labelFor(f)).filter((l) => l !== null && l !== undefined && l !== '') : [f.soil_no];
        const showAll = s.box.w / k > 95 && s.box.h / k > 14 * lines.length + 6; // enough room on screen for every line
        const fill = fillFor ? fillFor(f) : '#7cc47c';
        return (
          <g key={f.id}
            onClick={onFieldClick ? (e) => { if (!wasDrag()) { e.stopPropagation(); onFieldClick(f); } } : undefined}
            onMouseEnter={() => setHover(f.id)} onMouseLeave={() => setHover((h) => (h === f.id ? null : h))}
            onDragOver={onFieldDragOver ? (e) => { e.preventDefault(); onFieldDragOver(f, e); } : undefined}
            onDrop={onFieldDrop ? (e) => { e.preventDefault(); onFieldDrop(f, e); } : undefined}>
            <polygon className={'field' + (selectedId === f.id ? ' selected' : '') + (onFieldClick ? ' clickable' : '')} points={s.path}
              fill={fill || undefined} fillOpacity={selectedId === f.id ? Math.min(0.85, fieldOpacity + 0.25) : fieldOpacity}
              strokeWidth={(selectedId === f.id ? 3 : 1.4) * k} />
            {lines.length > 0 && showL && (
              <text x={s.cx} y={s.cy - (showAll ? (lines.length - 1) * 7 * k : 0)} textAnchor="middle" dominantBaseline="middle"
                className="lbl" style={{ fontSize: fs }}>
                {lines[0]}
                {showAll && lines.slice(1).map((l, i) => <tspan key={i} x={s.cx} dy={14 * k} className="sub" style={{ fontSize: 10.5 * k }}>{l}</tspan>)}
              </text>
            )}
            {subFor && showAll && showL && <text x={s.cx} y={s.cy + (lines.length * 7 + 8) * k} textAnchor="middle" className="sub" style={{ fontSize: 10 * k }}>{subFor(f)}</text>}
            {renderFieldExtra && renderFieldExtra(f, s, k)}
          </g>
        );
      })}
      {children}
    </g>
  );

  // scale bar: about 90 px long, in round metres
  const mPerPx = k * mpu;
  const barM = niceMetres(90 * mPerPx);
  const barPx = barM / mPerPx;

  return (
    <MapContext.Provider value={ctx}>
      <div ref={wrapRef} className={'farm-map-wrap fm-gis fm-base-' + base + (mode === '3d' ? ' fm-3d' : '')} style={{ height: size.h || undefined }}>
        {mode === '2d' && <div ref={elRef} className="fm-leaflet" style={{ height: size.h || 300 }} />}
        {mode === '2d' && ready && ReactDOM.createPortal(overlay, svgEl)}
        {mode === '3d' && size.w > 0 && (
          <FarmMap3D image={image} width={size.w} height={size.h} fields={f3.current.val} features={features3} markers={markerList} roads={roads3} model={model} dark={darkDoc}
            opacity={fieldOpacity} showFeatures={showF} featureLabels={featureLabels} showLabels={showL} autoRotate={spin} resetKey={reset3d}
            onFieldClick={onFieldClick ? (id) => { const x = shapes.find((s) => s.f.id === id); if (x) onFieldClick(x.f); } : undefined}
            onHover={setHover} />
        )}
        {mode === '3d' && <svg style={{ display: 'none' }} aria-hidden="true">{children}</svg>}
        <div className="map-tools">
          {mode === '2d' && <>
            <button type="button" onClick={() => zoomBy(0.75)} title="Zoom in" aria-label="Zoom in">+</button>
            <button type="button" onClick={() => zoomBy(-0.75)} title="Zoom out" aria-label="Zoom out">−</button>
          </>}
          <button type="button" onClick={fitAll} title={mode === '3d' ? 'Reset the 3D view' : 'Whole farm'} aria-label="Show the whole farm">⤢</button>
          <button type="button" className={'fm-tool-txt' + (mode === '3d' ? ' on' : '')} onClick={() => { setMode(mode === '3d' ? '2d' : '3d'); setHover(null); setCursor(null); }}
            title={mode === '3d' ? 'Back to the 2D map' : '3D view: orbit, tilt and zoom the farm'} aria-pressed={mode === '3d'}>{mode === '3d' ? '2D' : '3D'}</button>
          {mode === '3d' && (
            <button type="button" className={'fm-tool-txt' + (spin ? ' on' : '')} onClick={() => setSpin(!spin)} title="Turn slowly around the farm" aria-pressed={spin}>⟳</button>
          )}
          <button type="button" className={layersOpen ? 'on' : ''} onClick={() => setLayersOpen(!layersOpen)} title="Layers" aria-label="Layers" aria-expanded={layersOpen}>
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M12 3 2 8l10 5 10-5-10-5Zm-7.6 9L2 13l10 5 10-5-2.4-1.2L12 15.6 4.4 12Zm0 4L2 17l10 5 10-5-2.4-1.2L12 19.6 4.4 16Z" fill="currentColor" /></svg>
          </button>
          {toolbar}
        </div>
        {layersOpen && (
          <div className="fm-layers" role="dialog" aria-label="Map layers">
            <div className="fm-layers-h">Base map</div>
            {BASES.map(([key, label]) => (
              <FormControlLabel key={key} sx={LAYER_SX} label={label}
                control={<Radio size="small" name="fm-base" checked={base === key} onChange={() => setBase(key)} sx={LAYER_INPUT_SX} />} />
            ))}
            <div className="fm-layers-h">Overlays</div>
            <FormControlLabel sx={LAYER_SX} label="Land features"
              control={<Checkbox size="small" checked={showF} onChange={(e) => setShowF(e.target.checked)} sx={LAYER_INPUT_SX} />} />
            <FormControlLabel sx={LAYER_SX} label="Field labels"
              control={<Checkbox size="small" checked={showL} onChange={(e) => setShowL(e.target.checked)} sx={LAYER_INPUT_SX} />} />
            {mode === '3d' && <div className="fm-layers-note">3D: drag to orbit, right-drag to pan, wheel to zoom. Pins of the page show; other overlays are in 2D.</div>}
          </div>
        )}
        {hoverField && (
          <div className="map-hover">
            {([] as ReactNode[]).concat(labelFor ? labelFor(hoverField.f) : [hoverField.f.soil_no]).filter(Boolean).map((l, i) => (
              <div key={i} className={i === 0 ? 'h' : ''}>{l}</div>
            ))}
            {subFor && <div className="muted">{subFor(hoverField.f)}</div>}
            {hoverField.f.area_ha ? <div className="muted">{Number(hoverField.f.area_ha).toFixed(2)} ha</div> : null}
          </div>
        )}
        {mode === '2d' && ready && (
          <div className="fm-readout" aria-hidden="true">
            <span className="fm-scale"><i style={{ width: barPx }} />{fmtM(barM)}</span>
            {cursor && cursor[0] >= 0 && cursor[1] >= 0 && cursor[0] <= VIEW_W && cursor[1] <= VIEW_H &&
              <span className="fm-pos">E {fmtM(cursor[0] * mpu)} · S {fmtM(cursor[1] * mpu)}</span>}
          </div>
        )}
        {legend && legend.length > 0 && <MapLegend items={legend} />}
      </div>
    </MapContext.Provider>
  );
}

// A round marker that keeps its screen size at every zoom: r and strokeWidth are in screen pixels. In the 3D view it
// becomes a pin of the scene (colour, title, a text label and the click handler carry over).
export interface MapMarkerProps {
  x: number; y: number; r?: number; color: string; stroke?: string; strokeWidth?: number; title?: string; label?: ReactNode; labelClass?: string;
  onClick?: () => void; className?: string; icon?: ReactNode; children?: ReactNode;
}
export function MapMarker({ x, y, r = 7, color, stroke = '#fff', strokeWidth = 2, title, label, labelClass = 'lbl', onClick, className, icon, children }: MapMarkerProps): ReactElement | null {
  const { k, mode, register } = useMapView();
  const click = useRef(onClick);
  click.current = onClick;
  const labelText = textOf(label);
  useEffect(() => {
    if (mode !== '3d' || !register) return undefined;
    return register({ x, y, color, title, label: labelText, click });
  }, [mode, register, x, y, color, title, labelText]);
  if (mode === '3d') return null;
  return (
    <g transform={`translate(${x}, ${y})`} onClick={onClick} style={onClick ? { cursor: 'pointer' } : undefined}>
      <circle r={r * k} fill={color} stroke={stroke} strokeWidth={strokeWidth * k} className={className}>
        {title && <title>{title}</title>}
      </circle>
      {icon && <text y={0.35 * r * k} textAnchor="middle" className="icon" style={{ fontSize: r * 1.1 * k }}>{icon}</text>}
      {children}
      {label && <text x={(r + 4) * k} y={4 * k} className={labelClass}>{label}</text>}
    </g>
  );
}

export function MapLegend({ items }: { items: LegendItem[] }): ReactElement {
  return (
    <div className="map-legend">
      {items.map((it, i) => (
        <span key={i}><i className={it.shape === 'circle' ? 'c' : ''} style={{ background: it.color }} />{it.label}</span>
      ))}
    </div>
  );
}
// kept for pages that imported the SVG legend before
export const Legend = MapLegend;
