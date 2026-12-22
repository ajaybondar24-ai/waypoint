// Small SVG gear builder shared by the HUD steering widget and the menu decorations.

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Path data for a toothed gear outline centred on (0, 0). */
export function gearPath(teeth, outer, root) {
  const step = (Math.PI * 2) / teeth;
  const flank = [[-0.32, root], [-0.16, outer], [0.16, outer], [0.32, root]];
  let d = '';
  for (let i = 0; i < teeth; i++) {
    flank.forEach(([offset, radius], j) => {
      const angle = (i + offset) * step;
      d += `${i === 0 && j === 0 ? 'M' : 'L'} ${(Math.cos(angle) * radius).toFixed(2)},${(Math.sin(angle) * radius).toFixed(2)} `;
    });
  }
  return `${d}Z`;
}

function svgEl(tag, attrs) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
  return el;
}

/**
 * Draw a gear (outline, hub ring and spokes) into the SVG group `group`.
 * @param {SVGElement} group   target element, drawn around its own (0, 0)
 * @param {object} spec        teeth, outer/root radius, hub radius, spoke count
 * @param {string} bodyClass   CSS class for the toothed outline
 */
export function drawGear(group, { teeth, outer, root, hub, spokes }, bodyClass) {
  group.append(svgEl('path', { d: gearPath(teeth, outer, root), class: bodyClass }));
  group.append(svgEl('circle', { r: hub, class: 'ln faint' }));
  for (let i = 0; i < spokes; i++) {
    const angle = (i * Math.PI * 2) / spokes;
    group.append(svgEl('line', {
      x1: Math.cos(angle) * hub,
      y1: Math.sin(angle) * hub,
      x2: Math.cos(angle) * (root - 1.2),
      y2: Math.sin(angle) * (root - 1.2),
      class: 'ln faint',
    }));
  }
}
