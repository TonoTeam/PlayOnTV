// Open-Source Real Game Asset Loader (shared/sprite-loader.js)
// Loads local CC0 (Kenney 2D packs) & MIT (Microsoft FluentUI 3D) sprites, tiles, and scenic backdrops.

export class SpriteBank {
  constructor(basePath = '../assets/') {
    this.basePath = basePath;
    this.images = new Map();
    this.patterns = new WeakMap();
  }

  load(map) {
    for (const [key, relPath] of Object.entries(map)) {
      const img = new Image();
      img.decoding = 'async';
      img.src = this.basePath + relPath;
      this.images.set(key, img);
    }
    return this;
  }

  get(key) {
    const img = this.images.get(key);
    return img && img.complete && img.naturalWidth > 0 ? img : null;
  }

  /**
   * Draw centered sprite with optional rotation, horizontal flip, opacity, and additive blend.
   */
  draw(ctx, key, x, y, w, h = w, { rot = 0, flipX = false, alpha = 1, additive = false } = {}) {
    const img = this.get(key);
    if (!img) return false;
    ctx.save();
    if (alpha !== 1) ctx.globalAlpha *= alpha;
    if (additive) ctx.globalCompositeOperation = 'lighter';
    ctx.translate(x, y);
    if (rot) ctx.rotate(rot);
    if (flipX) ctx.scale(-1, 1);
    ctx.drawImage(img, -w / 2, -h / 2, w, h);
    ctx.restore();
    return true;
  }

  /**
   * Draw sprite preserving natural aspect ratio given target width (or height).
   */
  drawFit(ctx, key, x, y, targetW, { rot = 0, flipX = false, alpha = 1, additive = false } = {}) {
    const img = this.get(key);
    if (!img) return false;
    const aspect = img.naturalHeight / img.naturalWidth;
    return this.draw(ctx, key, x, y, targetW, targetW * aspect, { rot, flipX, alpha, additive });
  }

  /**
   * Draw full-bleed background image (CSS object-fit: cover) with optional atmospheric darken tint.
   */
  drawBackdrop(ctx, key, W, H, { alpha = 1, tint = null } = {}) {
    const img = this.get(key);
    if (!img) return false;
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    const scale = Math.max(W / iw, H / ih);
    const dw = iw * scale;
    const dh = ih * scale;
    ctx.save();
    if (alpha !== 1) ctx.globalAlpha *= alpha;
    ctx.drawImage(img, (W - dw) * 0.5, (H - dh) * 0.5, dw, dh);
    ctx.restore();
    if (tint) {
      ctx.save();
      ctx.fillStyle = tint;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }
    return true;
  }

  /**
   * Draw horizontally scrolling seamless parallax layer (clouds, hills, waves, ground).
   */
  drawParallax(ctx, key, offsetX, y, W, height, { alpha = 1 } = {}) {
    const img = this.get(key);
    if (!img) return false;
    const tileW = (img.naturalWidth / img.naturalHeight) * height;
    const shift = ((offsetX % tileW) + tileW) % tileW;
    ctx.save();
    if (alpha !== 1) ctx.globalAlpha *= alpha;
    for (let x = -shift; x < W + tileW; x += tileW) {
      ctx.drawImage(img, x, y, tileW + 1, height);
    }
    ctx.restore();
    return true;
  }

  /**
   * Fill a rectangle with a tiled texture sprite (wood floor, grass turf, ice, water, asphalt).
   */
  fillTiled(ctx, key, x, y, w, h, tileSize = 96, alpha = 1) {
    const img = this.get(key);
    if (!img) return false;
    ctx.save();
    if (alpha !== 1) ctx.globalAlpha *= alpha;
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    const aspect = img.naturalHeight / img.naturalWidth;
    const tw = tileSize;
    const th = tileSize * aspect;
    for (let py = y; py < y + h; py += th) {
      for (let px = x; px < x + w; px += tw) {
        ctx.drawImage(img, px, py, tw + 0.5, th + 0.5);
      }
    }
    ctx.restore();
    return true;
  }
}
