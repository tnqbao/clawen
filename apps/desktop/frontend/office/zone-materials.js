// The leisure illustrations include a baked-in room and warm spotlight.
// Keep the authored furniture silhouettes and anchors, not those room panels.
// Paths are in the native 398 px asset coordinate system.
const SURFACES = Object.freeze({
    water_bar: {
        // Cabinet, worktop and coffee machine.
        mask: 'M69 49 H380 V163 H126 V207 H69Z M282 50 V35 Q282 32 286 32 H332 Q336 32 336 37 V50Z M99 50 V47 Q106 44 114 47 V50Z M125 50 V47 Q132 44 139 47 V50Z M175 50 V47 H258 V50Z',
        shadow: { x: 220, y: 171, rx: 161, ry: 35 },
    },
    treadmill: {
        // Screen, rails, angled upright and deck; the opening underneath
        // the rails remains transparent instead of carrying the room matte.
        mask: 'M137 52 Q137 47 143 47 H151 Q161 49 168 57 L172 94 L166 102 L150 99 Q138 94 137 82Z M165 57 H214 V63 H176 L176 105 H170Z M153 98 L172 101 H214 V107 H177 L152 163 H138Z M169 117 H292 Q302 117 304 126 V170 Q303 175 295 175 H133 V169 L142 158 H155Z',
        shadow: { x: 219, y: 173, rx: 106, ry: 25 },
    },
    toilet: {
        // Cistern, raised lid, seat and pedestal. The wall-mounted prop is
        // deliberately excluded along with the baked wall and baseboard.
        mask: 'M143 107 H163 V103 Q167 99 172 104 L180 141 H216 Q239 141 240 157 Q241 174 228 180 L224 198 Q219 211 203 213 H163 Q144 211 144 194 V147 H141 V126Z',
        shadow: { x: 193, y: 211, rx: 72, ry: 24 },
    },
});

const cache = new WeakMap();

function materialSurface(image, mask) {
    if (cache.has(image)) return cache.get(image);

    const surface = document.createElement('canvas');
    surface.width = image.width;
    surface.height = image.height;
    const context = surface.getContext('2d', { willReadFrequently: true });

    // Native canvas clipping preserves antialiasing on curved furniture.
    context.save();
    context.clip(new Path2D(mask));
    context.drawImage(image, 0, 0);
    context.restore();

    // A low-saturation neutral material pass removes the baked yellow
    // spotlight. Pixel processing is cached for each source, not per frame.
    const pixels = context.getImageData(0, 0, surface.width, surface.height);
    const values = pixels.data;
    for (let i = 0; i < values.length; i += 4) {
        if (!values[i + 3]) continue;

        const luminance = .2126 * values[i] + .7152 * values[i + 1] + .0722 * values[i + 2];
        const neutral = 8 + luminance * .9;

        for (let channel = 0; channel < 3; channel++) {
            values[i + channel] = neutral * .83 + values[i + channel] * .17;
        }
    }
    context.putImageData(pixels, 0, 0);
    cache.set(image, surface);
    return surface;
}

// Shadows belong to the continuous office floor, rather than to an opaque
// rectangular image. This gradient is independent of framing or theme zoom.
export function contactShadow(context, x, y, rx, ry, strength = .34) {
    context.save();
    context.translate(x, y);
    context.scale(rx, ry);
    const shadow = context.createRadialGradient(0, 0, 0, 0, 0, 1);
    shadow.addColorStop(0, `rgba(0,0,0,${strength})`);
    shadow.addColorStop(.5, `rgba(0,0,0,${strength * .6})`);
    shadow.addColorStop(1, 'rgba(0,0,0,0)');
    context.fillStyle = shadow;
    context.fillRect(-1, -1, 2, 2);
    context.restore();
}

export function drawDarkZoneMaterial(context, name, image, x, y, width) {
    const material = SURFACES[name];
    if (!material || !image) return false;

    const scale = width / image.width;
    const shadow = material.shadow;
    contactShadow(context, x + shadow.x * scale, y + shadow.y * scale, shadow.rx * scale, shadow.ry * scale);

    const surface = materialSurface(image, material.mask);
    context.drawImage(surface, x, y, width, image.height * scale);
    return true;
}
