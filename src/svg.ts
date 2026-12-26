import { createHash } from 'node:crypto';
import { SaxesParser } from 'saxes';
import { CANVAS_SIZE, MAX_ELEMENTS_PER_DRAW } from './limits.ts';
import type { Messages } from './texts.ts';

const SHAPES = new Set(['path', 'line', 'polyline', 'polygon', 'rect', 'circle', 'ellipse', 'text']);
const ELEMENTS = new Set([
  ...SHAPES, 'svg', 'g', 'defs', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'tspan',
]);
/** 描画に影響しないので、中身ごと取り除いてよい要素 */
const REMOVED = new Set(['title', 'desc', 'metadata']);

const PRESENTATION = new Set([
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap',
  'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset', 'opacity', 'color',
  'stop-color', 'stop-opacity', 'clip-path', 'clip-rule', 'display', 'visibility', 'paint-order',
  'font-size', 'font-weight', 'font-style', 'letter-spacing', 'word-spacing', 'text-anchor',
  'text-decoration', 'dominant-baseline',
]);
const ATTRIBUTES = new Set([
  ...PRESENTATION, 'd', 'points', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'fx', 'fy',
  'width', 'height', 'dx', 'dy', 'rotate', 'pathLength', 'transform', 'offset', 'gradientUnits',
  'gradientTransform', 'spreadMethod', 'clipPathUnits', 'textLength', 'lengthAdjust',
]);
/** 警告を出さずに捨てる属性 */
const SILENT = /^(xmlns(:.*)?|version|xml:space|xml:lang|font-family)$/;
const FORBIDDEN_ATTRIBUTE = /^(on.*|(xlink:)?href|src)$/i;

type Node = { name: string; attributes: Record<string, string>; children: (Node | string)[] };
export type Layer = { svg: string; elements: number; warnings: string[]; ids: Record<string, string> };
export class SvgError extends Error {}

const escapeXml = (s: string) =>
  s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function parse(source: string, m: Messages): Node {
  const root: Node = { name: '#root', attributes: {}, children: [] };
  const stack: Node[] = [root];
  let removedDepth = 0;
  let count = 0;
  const parser = new SaxesParser({ fragment: true });
  const where = () => m.position(parser.line, parser.column);
  const fail = (message: string) => {
    throw new SvgError(`${message}${where()}`);
  };

  parser.on('error', e => fail(m.svgSyntax(e.message.replace(/^\d+:\d+: /, ''))));
  parser.on('doctype', () => fail(m.svgForbiddenElement('DOCTYPE')));
  parser.on('opentag', tag => {
    if (REMOVED.has(tag.name)) removedDepth++;
    if (removedDepth > 0) return;
    if (!ELEMENTS.has(tag.name) || (tag.name === 'svg' && stack.length > 1)) fail(m.svgForbiddenElement(tag.name));
    if (++count > MAX_ELEMENTS_PER_DRAW) fail(m.tooManyElements(MAX_ELEMENTS_PER_DRAW));
    const node: Node = { name: tag.name, attributes: { ...(tag.attributes as Record<string, string>) }, children: [] };
    stack[stack.length - 1]!.children.push(node);
    stack.push(node);
  });
  parser.on('closetag', tag => {
    if (removedDepth > 0) {
      if (REMOVED.has(tag.name)) removedDepth--;
      return;
    }
    stack.pop();
  });
  const text = (t: string) => {
    if (removedDepth > 0) return;
    const parent = stack[stack.length - 1]!;
    if (parent.name === 'text' || parent.name === 'tspan') parent.children.push(t);
    else if (t.trim()) fail(m.svgStrayText(t.trim().slice(0, 40)));
  };
  parser.on('text', text);
  parser.on('cdata', text);

  parser.write(source.replace(/^\uFEFF?\s*<\?xml[^>]*\?>/, '')).close();
  return root;
}

/**
 * SVG断片を検査し、許可した要素と属性だけで組み立て直す。
 * inherited には、土台の版で定義済みの id（元の名前 → 実際の id）を渡す。
 */
export function sanitizeSvg(source: string, inherited: Record<string, string>, m: Messages): Layer {
  const root = parse(source, m);
  const prefix = `i${createHash('sha256').update(source).digest('hex').slice(0, 10)}`;
  const ids: Record<string, string> = Object.create(null);
  const ignored = new Set<string>();
  const warnings: string[] = [];
  let elements = 0;

  const collectIds = (node: Node) => {
    const id = node.attributes['id'];
    if (id !== undefined) {
      if (Object.hasOwn(ids, id)) throw new SvgError(m.svgDuplicateId(id));
      ids[id] = `${prefix}-${Object.keys(ids).length}`;
    }
    for (const child of node.children) if (typeof child !== 'string') collectIds(child);
  };
  collectIds(root);

  const cleanValue = (name: string, value: string): string => {
    if (!/url\s*\(/i.test(value)) return value;
    const match = /^\s*url\(\s*(["']?)#([^"')]+)\1\s*\)\s*([#\w(),.%\s-]*)$/.exec(value);
    if (!match || /url/i.test(match[3]!)) throw new SvgError(m.svgExternalReference(name));
    const id = match[2]!;
    const target = Object.hasOwn(ids, id) ? ids[id] : Object.hasOwn(inherited, id) ? inherited[id] : undefined;
    if (!target) throw new SvgError(m.svgMissingReference(id));
    return `url(#${target}) ${match[3]}`.trim();
  };

  const attributesOf = (node: Node): string => {
    const out: string[] = [];
    const put = (name: string, value: string) => out.push(`${name}="${escapeXml(value)}"`);
    for (const [name, value] of Object.entries(node.attributes)) {
      if (FORBIDDEN_ATTRIBUTE.test(name)) throw new SvgError(m.svgForbiddenAttribute(name));
      if (name === 'id') put('id', ids[value]!);
      else if (name === 'style') {
        const kept: string[] = [];
        for (const declaration of value.split(';')) {
          const colon = declaration.indexOf(':');
          if (colon < 0) continue;
          const property = declaration.slice(0, colon).trim().toLowerCase();
          const propertyValue = declaration.slice(colon + 1).trim();
          if (PRESENTATION.has(property)) kept.push(`${property}:${cleanValue(property, propertyValue)}`);
          else if (!SILENT.test(property)) ignored.add(`style ${property}`);
        }
        if (kept.length) put('style', kept.join(';'));
      } else if (ATTRIBUTES.has(name)) put(name, cleanValue(name, value));
      else if (!SILENT.test(name)) ignored.add(name);
    }
    return out.length ? ` ${out.join(' ')}` : '';
  };

  const svgRoot = (node: Node): string => {
    const { viewBox, width, height, preserveAspectRatio: _, ...rest } = node.attributes;
    let box = [0, 0, CANVAS_SIZE, CANVAS_SIZE];
    const size = [width, height].map(v => Number(/^\s*([\d.]+)(px)?\s*$/.exec(v ?? '')?.[1]));
    if (viewBox !== undefined) box = viewBox.trim().split(/[\s,]+/).map(Number);
    else if (size.every(v => v > 0)) box = [0, 0, ...size];
    if (box.length !== 4 || !box.every(Number.isFinite) || box[2]! <= 0 || box[3]! <= 0) {
      throw new SvgError(m.svgBadViewBox(viewBox ?? ''));
    }
    if (box.join() !== [0, 0, CANVAS_SIZE, CANVAS_SIZE].join()) warnings.push(m.svgScaled(box.join(' ')));
    const attributes = attributesOf({ ...node, attributes: rest });
    return `<svg x="0" y="0" width="${CANVAS_SIZE}" height="${CANVAS_SIZE}" viewBox="${box.join(' ')}"${attributes}>`;
  };

  const serialize = (node: Node): string => {
    if (SHAPES.has(node.name)) elements++;
    const inner = node.children.map(c => (typeof c === 'string' ? escapeXml(c) : serialize(c))).join('');
    if (node.name === 'svg') return `${svgRoot(node)}${inner}</svg>`;
    return `<${node.name}${attributesOf(node)}>${inner}</${node.name}>`;
  };

  const body = root.children.map(c => (typeof c === 'string' ? '' : serialize(c))).join('');
  if (elements === 0 && Object.keys(ids).length === 0) throw new SvgError(m.svgEmpty);
  if (ignored.size) warnings.push(m.svgIgnored([...ignored].slice(0, 12).join(', ')));
  return { svg: `<g>${body}</g>`, elements, warnings, ids };
}
