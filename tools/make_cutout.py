# 立ち絵の白背景を透過する：AI（isnet-anime）でマスク → 輪郭2pxの白にじみを除去
import sys, numpy as np
from PIL import Image
from scipy import ndimage as ndi
from rembg import new_session, remove
sess = new_session('isnet-anime')
for src, dst in zip(sys.argv[1::2], sys.argv[2::2]):
    im = Image.open(src).convert('RGB')
    a = np.asarray(remove(im, session=sess))[:, :, 3].astype(float) / 255
    c = np.asarray(im).astype(float)
    a[a < .08] = 0
    # 背景との境目から2px以内：白とのにじみ具合からアルファを計算し直す
    fg = a >= .5
    band = fg & ndi.binary_dilation(~fg, iterations=2)
    c2a = np.clip((255 - c.min(2)) / 160, 0, 1)
    a = np.where(band, np.minimum(a, c2a), a)
    # 半透明部分は白を差し引いて本来の色に戻す
    m = (a > .02) & (a < .98)
    am = a[m][:, None]
    c[m] = np.clip((c[m] - (1 - am) * 255) / am, 0, 255)
    out = np.dstack([c, a * 255]).astype('uint8')
    Image.fromarray(out, 'RGBA').resize((600, 800), Image.LANCZOS).save(dst)
    print(dst)
