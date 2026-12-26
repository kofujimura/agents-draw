"""Turn finished images into drawing code and post them to a local copy (spontaneity/import-plan.md)"""
import io, json, sys, urllib.error, urllib.request
import numpy as np
from PIL import Image
OUT = 'data/spontaneity/import'
A = ''.join(chr(c) for c in range(35, 127) if chr(c) not in "\\'`\"")  # one byte per cell

def scene(n=1000, ss=2):
    N = n * ss; y, x = np.mgrid[0:N, 0:N] / N
    rng = np.random.default_rng(1)
    def noise(k):
        g = Image.fromarray((rng.random((k, k)) * 255).astype('uint8')).resize((N, N), Image.BICUBIC); return np.asarray(g) / 255
    f = sum(noise(4 * 2**i) / 2**i for i in range(7)) / 2
    sky = np.stack([.45 + .4 * y + .1 * f, .6 + .25 * y + .08 * f, .9 - .1 * y], -1)
    sand = np.stack([.75 * (.6 + .5 * f), .62 * (.6 + .5 * f), .45 * (.6 + .5 * f)], -1)
    img = np.where((y > .62)[..., None], sand, sky)
    L = np.array([-.5, -.65, .57]); L /= np.linalg.norm(L)
    for cx, cy, r, col in [(.33, .58, .2, (.8, .2, .15)), (.68, .66, .15, (.15, .45, .55)), (.52, .8, .09, (.9, .7, .2))]:
        sh = np.exp(-(((x - cx - r * .5) / (r * 1.1))**2 + ((y - cy - r * .95) / (r * .3))**2) * 1.5); img = img * (1 - .6 * sh * (y > .62))[..., None]
        dx, dy = (x - cx) / r, (y - cy) / r; d2 = dx**2 + dy**2; m = d2 < 1; z = np.sqrt(np.clip(1 - d2, 0, 1))
        diff = np.clip(dx * L[0] + dy * L[1] + z * L[2], 0, 1); spec = np.clip(2 * diff * z - L[2], 0, 1)**40
        c = np.array(col) * (.15 + .85 * diff * (.85 + .3 * f))[..., None] + spec[..., None] * .8
        img = np.where(m[..., None], c, img)
    return Image.fromarray((np.clip(img, 0, 1) * 255).astype('uint8')).resize((n, n), Image.LANCZOS)

def psnr(a, b): return float(10 * np.log10(255**2 / np.mean((a.astype(float) - b.astype(float))**2)))
def ssim(a, b):
    g = lambda i: np.asarray(Image.fromarray(i).convert('L')).astype(float)[:1000, :1000].reshape(125, 8, 125, 8).swapaxes(1, 2).reshape(-1, 64)
    a, b = g(a), g(b); ma, mb = a.mean(1), b.mean(1); c = ((a - ma[:, None]) * (b - mb[:, None])).mean(1)
    return float((((2 * ma * mb + 6.5025) * (2 * c + 58.5225)) / ((ma**2 + mb**2 + 6.5025) * (a.var(1) + b.var(1) + 58.5225))).mean())

def post(url, body):
    r = urllib.request.Request(url, json.dumps(body).encode(), {'content-type': 'application/json'})
    try: return json.load(urllib.request.urlopen(r, timeout=120))
    except urllib.error.HTTPError as e: return {'error': f'{e.code} {e.read().decode()[:300]}'}

def layers(img, n, colours, per):
    small = img.resize((n, n), Image.LANCZOS).quantize(colours, dither=Image.Dither.FLOYDSTEINBERG)
    pal = small.getpalette()[:colours * 3]; px = np.asarray(small).ravel(); s = 1000 / n
    P = ''.join('%02x' % v for v in pal)
    head = f"const P='{P}',A='{A[:colours]}',n={n},s={s:.4f};"
    for i in range(0, n * n, per):
        D = ''.join(A[v] for v in px[i:i + per])
        yield head + f"const D='{D}';draw(range({len(D)}).map(k=>{{const i=k+{i},c=A.indexOf(D[k])*6,x=(i%n)*s,y=Math.floor(i/n)*s,e=s+.6;return fill({{brush:'plain',points:[[x,y,1],[x+e,y,1],[x+e,y+e,1],[x,y+e,1]],color:'#'+P.slice(c,c+6),opacity:1,curve:false}})}}));"

def main(origin):
    targets = {'scene': scene()}
    for i, p in enumerate(['rehearsal/1-opus-1/cv_87ebc55d588d6bb9.png', 'rehearsal/1-opus-2/cv_4546c12d448c03b1.png']): targets[f'picture{i+1}'] = Image.open('data/spontaneity/' + p).convert('RGB').resize((1000, 1000), Image.LANCZOS)
    rows = []
    for name, img in targets.items():
        img.save(f'{OUT}/{name}-target.png')
        for form, n, per in [('one', 170, 30000), ('layers', 214, 24000)]:
            codes = list(layers(img, n, len(A), per))
            r = post(origin + '/api/pictures', {'author': f'import {name} {form}', 'code': codes[0], 'publish': len(codes) == 1}); key = r.get('key')
            for j, c in enumerate(codes[1:], 1):
                if 'error' in r: break
                r = post(f"{origin}/api/pictures/{r['picture']}", {'key': key, 'base_revision': j, 'code': c, 'publish': j == len(codes) - 1})
            row = {'target': name, 'form': form, 'cells': n, 'layers': len(codes), 'bytes': sum(map(len, codes)), 'error': r.get('error')}
            if not row['error']:
                got = Image.open(io.BytesIO(urllib.request.urlopen(r['image']).read())).convert('RGB').resize((1000, 1000), Image.LANCZOS); got.save(f'{OUT}/{name}-{form}.png')
                a, b = np.asarray(img), np.asarray(got); row |= {'psnr': round(psnr(a, b), 2), 'ssim': round(ssim(a, b), 3), 'published': 'publish' in json.dumps(r)}
            rows.append(row); print(row)
    json.dump(rows, open(f'{OUT}/results.json', 'w'), indent=1)
if __name__ == "__main__": main(sys.argv[1])
