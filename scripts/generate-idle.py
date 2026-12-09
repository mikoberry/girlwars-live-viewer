"""从零生成一个天然闭合的 idle 动画，不依赖任何原始动画片段。

设计要点：
1. 所有曲线都是整数周期正弦/余弦，首尾数值与导数完全一致 -> 循环点无跳变。
2. 驱动头部/身体的主姿态参数，幅度参照原动画值域，让动作清晰可见。
   物理弹簧、库内置 breath、focus 跟随在播放本动画时全部冻结（见 Live2DViewer），
   因此画面 100% 由这里的曲线决定，导出与预览、首帧与末帧完全一致。
3. 其余参数写成常量（取原始动画 t=0 的姿态作为基准），保证画面确定。

用法: python scripts/generate-idle.py <原始idle备份> <输出motion3.json>
"""
import json
import math
import sys

DURATION = 4.0          # 秒，必须等于所有波的周期整数倍基准
FPS = 30                # 采样率
N = int(round(DURATION * FPS))

# 驱动参数: (基准覆盖, 幅度, 周期数, 相位)
# 基准值留 None 表示沿用原动画 t=0 的数值；周期数取整数保证首尾闭合。
# 幅度参照原动画采样值域，取中间偏小的量，动作清晰但不过分。
WAVES = {
    'ParamAngleX':          (None,  4.0, 1, 0.0),           # 头部上下点头（幅度≈值域1/4）
    'ParamAngleYA':         (None,  3.0, 1, 0.0),            # 头部左右轻摆
    'ParamAngleZ':          (None,  1.8, 1, math.pi),        # 头部轻微歪斜
    'ParamNeckZ':           (None,  1.2, 1, math.pi),        # 颈部跟随
    'ParamBodyAngleXA':     (None,  1.5, 1, 0.0),            # 身体前后呼吸
    'ParamBodyAngleYA':     (None,  2.0, 1, 0.0),           # 身体左右呼吸
    'ParamWaistZ':          (None,  1.5, 2, 0.0),           # 腰部轻摆
    'ParamChestZ':          (None,  2.5, 1, 0.0),            # 胸腔起伏
    'ParamShoulderRStretch': (None, 0.8, 1, 0.0),
    'ParamShoulderLStretch': (None, 0.8, 1, math.pi),
    'ParamMouthForm':       (None,  0.15, 2, 0.0),
}

# 眼睛保持睁开，避免库在 motionUpdated=true 时不眨眼导致的状态不确定
CONSTANTS = {
    'ParamEyeLOpen': 0.8,
    'ParamEyeROpen': 0.8,
}


def parse_segments(s):
    """解析原 motion3 的 Segments，返回首值。"""
    if not s or len(s) < 2:
        return 0.0
    return float(s[1])


def main(src, dst):
    with open(src, encoding='utf-8') as f:
        original = json.load(f)

    # 从原始动画取每个参数 t=0 的姿态作为基准（不被驱动的参数固定在此值）
    bases = {}
    for curve in original.get('Curves', []):
        pid = ''.join(curve.get('Id', []))
        bases[pid] = parse_segments(curve.get('Segments'))

    curves = []
    for pid, base0 in bases.items():
        if pid in CONSTANTS:
            values = [CONSTANTS[pid]] * (N + 1)
        elif pid in WAVES:
            override, amp, cycles, phase = WAVES[pid]
            base = base0 if override is None else override
            # 用 (1 - cos(2π·k·t/T))/2 型缓动：首尾值相同且导数为 0，
            # 循环点前后几帧几乎不动，编码成整数帧视频后首末帧也完全对齐。
            # 相位通过 cos 的平移实现，保持首尾导数为 0。
            values = [
                base + amp * (1 - math.cos(2 * math.pi * cycles * t / DURATION + phase)) / 2
                for t in (i / FPS for i in range(N + 1))
            ]
            # 强制末点等于首点，消除浮点误差导致的 1e-15 级偏差
            values[-1] = values[0]
        else:
            values = [base0] * (N + 1)

        # Segments 格式: [t0, v0, 2, 0, v0, 0, t1, v1, 0, t2, v2, ...]
        segments = [0.0, round(values[0], 5), 2, 0.0, round(values[0], 5)]
        for i in range(1, N + 1):
            segments.extend([0, round(i / FPS, 5), round(values[i], 5)])

        curves.append({
            'Target': 'Parameter',
            'Id': pid,
            'Segments': segments,
        })

    point_count = sum(len(c['Segments']) for c in curves)
    segment_count = sum((len(c['Segments']) - 2) // 3 + 2 for c in curves)
    data = {
        'Version': 3,
        'Meta': {
            'Name': 'idle_smooth_generated',
            'Duration': DURATION,
            'Fps': float(FPS),
            'Loop': True,
            'AreBeziersRestricted': True,
            'CurveCount': len(curves),
            'UserDataCount': 0,
            'TotalPointCount': point_count,
            'TotalSegmentCount': segment_count,
            'TotalUserDataSize': 0,
        },
        'Curves': curves,
    }
    with open(dst, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))

    driven = ', '.join(WAVES)
    print(f'{dst}: {DURATION}s @ {FPS}fps, {len(curves)} curves, '
          f'{N} samples/curve, seg={segment_count}')
    print(f'driven: {driven}')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
