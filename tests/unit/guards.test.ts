import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, test } from 'vitest'

// C5 (plan 07): guards so nobody adds by mistake what the legal notes (plan 06) forbid.
// They scan every file under src/ (contents and paths).

const SRC = join(process.cwd(), 'src')

type Guard = { name: string; pattern: RegExp; why: string }

const GUARDS: Guard[] = [
  {
    name: 'GPS / location',
    pattern: /geolocation/i,
    why: '06 §3: chỉ thu dữ liệu đúng phạm vi đã báo và đã được đồng ý; app không thu vị trí GPS (07 C5).',
  },
  {
    name: 'face detection / recognition',
    pattern: /FaceDetector|face-api|faceapi|face_recognition|faceRecognition|faceLandmark|blazeface|facemesh|nhận diện (khuôn )?mặt/i,
    why: '06 §6: không bao giờ thêm nhận diện khuôn mặt (ảnh mặt dùng để nhận diện có thể là dữ liệu sinh trắc học, nhạy cảm).',
  },
  {
    name: 'payment / wallet / withdraw',
    pattern: /withdraw|wallet|payout|rút tiền|rut-?tien|ví điện tử|vi-?dien-?tu/i,
    why: '06 §8: app chỉ ghi sổ, không giữ tiền, không chuyển tiền, không làm ví; không thêm nút "rút tiền" khi chưa có ý kiến luật sư.',
  },
]

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  )
}

function findViolations(guard: Guard, entries: { path: string; text: string }[]): string[] {
  const out: string[] = []
  for (const { path, text } of entries) {
    if (guard.pattern.test(path)) out.push(`${path} (đường dẫn)`)
    text.split('\n').forEach((line, i) => {
      if (guard.pattern.test(line)) out.push(`${path}:${i + 1}: ${line.trim()}`)
    })
  }
  return out
}

// The public data policy page states in plain words that the app does NOT do these things; its prose is exempt.
const POLICY_PAGE = 'src/app/chinh-sach-du-lieu/page.tsx'

const SOURCES = files(SRC).filter((f) => relative(process.cwd(), f).replaceAll('\\', '/') !== POLICY_PAGE).map((f) => ({
  path: relative(process.cwd(), f).replaceAll('\\', '/'),
  text: /\.(tsx?|jsx?|mjs|cjs|css|json|sql|md)$/.test(f) ? readFileSync(f, 'utf8') : '',
}))

describe('guards catch what they are meant to catch', () => {
  const sample = [
    { path: 'src/a.ts', text: 'navigator.geolocation.getCurrentPosition(cb)' },
    { path: 'src/b.ts', text: 'const d = new FaceDetector()' },
    { path: 'src/app/ops/withdraw/page.tsx', text: '' },
    { path: 'src/c.tsx', text: '<button>Rút tiền</button>' },
  ]
  test.each(GUARDS)('$name', (g) => {
    expect(findViolations(g, sample).length).toBeGreaterThan(0)
  })
})

describe('src/ respects plan 06', () => {
  test('scans a non-empty source tree', () => {
    expect(SOURCES.length).toBeGreaterThan(10)
  })
  test.each(GUARDS)('no $name', (g) => {
    const hits = findViolations(g, SOURCES)
    expect(hits, `${g.why}\nTìm thấy:\n${hits.join('\n')}`).toEqual([])
  })
})
