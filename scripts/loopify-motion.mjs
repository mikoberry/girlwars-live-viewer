// 给 motion3.json 追加一段“收势”过渡，让末帧参数平滑回到首帧，循环时不再跳变。
// 用法: node scripts/loopify-motion.mjs <motion3.json> [过渡秒数]
import fs from 'node:fs'
import path from 'node:path'

const file = process.argv[2]
const transition = Number(process.argv[3] || 2)
if (!file || !fs.existsSync(file)) {
  console.error('用法: node scripts/loopify-motion.mjs <motion3.json> [过渡秒数]')
  process.exit(1)
}

// 解析 motion3 的 Segments：[t0, v0, type]，type=1 后跟 6 个贝塞尔数，否则跟 2 个数。
function keyframes(segs) {
  const out = [[segs[0], segs[1]]]
  let i = 2
  while (i < segs.length) {
    const type = segs[i]
    if (type === 1) {
      if (i + 6 >= segs.length) break
      out.push([segs[i + 5], segs[i + 6]])
      i += 7
    } else {
      if (i + 2 >= segs.length) break
      out.push([segs[i + 1], segs[i + 2]])
      i += 3
    }
  }
  return out
}

const data = JSON.parse(fs.readFileSync(file, 'utf8'))
const duration = data.Meta.Duration
const end = duration + transition
let fixed = 0

for (const curve of data.Curves) {
  const segs = curve.Segments
  const kfs = keyframes(segs)
  if (kfs.length < 2) continue
  const first = kfs[0][1]
  const last = kfs[kfs.length - 1][1]
  if (Math.abs(last - first) < 1e-4) continue

  // 贝塞尔控制点用 smoothstep 形状：先贴住末值，再平滑落到首值。
  const cp1x = duration + transition * 0.35
  const cp2x = duration + transition * 0.65
  segs.push(1, cp1x, last, cp2x, first, end, first)
  fixed++
}

data.Meta.Duration = end
data.Meta.TotalPointCount = (data.Meta.TotalPointCount || 0) + fixed
data.Meta.TotalSegmentCount = (data.Meta.TotalSegmentCount || 0) + fixed

fs.writeFileSync(file, JSON.stringify(data, null, 1) + '\n', 'utf8')
console.log(`${path.basename(file)}: 修正 ${fixed} 条曲线, ${duration}s -> ${end}s`)
