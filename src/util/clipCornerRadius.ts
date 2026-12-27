// `postcss-smooth-corners` enlarges a squircle radius by this factor, and `clip-path` draws only round corners
const SQUIRCLE_RADIUS_SCALE = 1.715;

export function getClipBorderRadius(style: CSSStyleDeclaration) {
  if (!getIsSquircle(style)) return style.borderRadius;

  return getClipCornerRadii(style).map((radius) => `${radius}px`).join(' ');
}

export function getClipCornerRadii(style: CSSStyleDeclaration) {
  const scale = getIsSquircle(style) ? SQUIRCLE_RADIUS_SCALE : 1;

  return getBorderRadii(style).map((radius) => (parseFloat(radius) || 0) / scale);
}

/** The corners of a box styled with `style`: top left, top right, bottom right and bottom left */
export function getBorderRadii(style: CSSStyleDeclaration) {
  return [
    style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius,
  ];
}

export function getIsSquircle(style: CSSStyleDeclaration) {
  return /squircle|superellipse\(2\)/.test(style.getPropertyValue('corner-shape'));
}
