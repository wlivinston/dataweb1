// @vitest-environment node
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { createWorker } from 'tesseract.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { isSideways, eraseLines, quarterTurn, tiltOf, straighten, toBmp, toGray, type GrayImage } from '../tax/w2Image'
import { LANGUAGE_PATH, recogniserFrom, type OcrWorker } from '../tax/w2Ocr'
import { amountText, checkShares, labelled, lineThrough, readW2Picture, type Recognise, type Word } from '../tax/w2Scan'
import type { W2BoxKey, W2BoxRead } from '../tax/w2Parse'

const valuesOf = (r: Awaited<ReturnType<typeof readW2Picture>>) => {
  if (!r.ok) throw new Error(r.reason)
  return Object.fromEntries(Object.entries(r.boxes).map(([k, b]) => [k, b!.value]))
}

// The pictures are the IRS's 2025 Form W-2 with invented amounts printed in
// it, then tilted, shadowed, blurred or turned as a phone would. The amounts
// below are the ones that were printed, not what the reader returned.
describe('real pictures through the real recogniser', () => {
  let worker: Awaited<ReturnType<typeof createWorker>>
  beforeAll(async () => {
    worker = await createWorker('eng', 1, { langPath: path.resolve('node_modules/@tesseract.js-data/eng/4.0.0_best_int'), cacheMethod: 'none' })
  }, 30_000)
  afterAll(async () => { await worker.terminate() })
  const read = async (name: string) => {
    const image = await loadImage(path.resolve('src/lib/__tests__/fixtures/w2', name))
    const canvas = createCanvas(image.width, image.height)
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, 0)
    const gray = toGray(context.getImageData(0, 0, image.width, image.height).data, image.width, image.height)
    return readW2Picture(gray, recogniserFrom(worker as unknown as OcrWorker, bmp => Buffer.from(bmp)))
  }

  it('a tilted photo with a shadow', async () => {
    const r = await read('photo.jpg')
    expect(valuesOf(r)).toEqual({
      wages: 28_985, federalWithheld: 5_293.18, socialSecurityWages: 28_985, socialSecurityWithheld: 1_797.07, medicareWages: 28_985, medicareWithheld: 420.28,
    })
    expect(r).toMatchObject({ year: 2025, employer: 'Harbor Logistics LLC' })
    // Printed as 52-1234567 in box b; box 7 is empty.
    expect(r).toMatchObject({ ein: '52-1234567', pay: {}, payUnread: [] })
    expect(Object.keys(r.snippets!)).toHaveLength(7)
    // The Social Security number on the form is 123-45-6789.
    expect(JSON.stringify({ ...r, snippets: null })).not.toContain('6789')
  }, 60_000)

  it('a phone held sideways', async () => {
    expect(valuesOf(await read('sideways.jpg'))).toEqual({
      wages: 100_907.51, federalWithheld: 16_412.99, socialSecurityWages: 109_840.73, socialSecurityWithheld: 6_810.13, medicareWages: 109_840.73, medicareWithheld: 1_592.69,
    })
  }, 90_000)
})

describe('the 2026 form in a picture', () => {
  let worker: Awaited<ReturnType<typeof createWorker>>
  beforeAll(async () => {
    worker = await createWorker('eng', 1, { langPath: path.resolve('node_modules/@tesseract.js-data/eng/4.0.0_best_int'), cacheMethod: 'none' })
  }, 30_000)
  afterAll(async () => { await worker.terminate() })
  const read = async (name: string) => {
    const image = await loadImage(path.resolve('src/lib/__tests__/fixtures/w2', name))
    const canvas = createCanvas(image.width, image.height)
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, 0)
    const r = await readW2Picture(toGray(context.getImageData(0, 0, image.width, image.height).data, image.width, image.height), recogniserFrom(worker as unknown as OcrWorker, bmp => Buffer.from(bmp)))
    if (!r.ok) throw new Error(r.reason)
    return r
  }

  it('box 7, codes TP and TT, and the employer number', async () => {
    const r = await read('tips2026.jpg')
    expect(Object.fromEntries(Object.entries(r.pay).map(([k, b]) => [k, b!.value]))).toEqual({ socialSecurityTips: 3_461.33, codeTP: 3_461.33, codeTT: 4_707.16 })
    expect([r.ein, r.payUnread]).toEqual(['15-8630031', []])
    expect(Object.keys(r.snippets!)).toEqual(expect.arrayContaining(['socialSecurityTips', 'codeTP', 'ein']))
  }, 60_000)

  // Found while building this. The amounts are printed across the form's ruled
  // lines; box 4 is 1,198.86 and used to be read, four times over, as 1,198.85.
  it('leaves a box empty when a ruled line runs through its number', async () => {
    const r = await read('overprinted.jpg')
    const printed: Record<string, number> = {
      wages: 19_336.48, federalWithheld: 1_019.57, socialSecurityWages: 9_668.24, socialSecurityWithheld: 1_198.86, medicareWages: 19_336.48, medicareWithheld: 280.38,
    }
    for (const [key, box] of Object.entries(r.boxes)) expect([key, box!.value]).toEqual([key, printed[key]])
    expect(r.boxes.socialSecurityWithheld).toBeUndefined()
  }, 60_000)
})

describe('when the recogniser is wrong', () => {
  const paper: GrayImage = { width: 2000, height: 1300, data: new Uint8Array(2000 * 1300).fill(255) }
  const word = (text: string, left: number, top: number, width = text.length * 14): Word =>
    ({ text, left, top, right: left + width, bottom: top + 22, baseline: top + 18 })
  const LABELS: Array<[W2BoxKey, string, number, number]> = [
    ['wages', '1 Wages, tips, other compensation', 1100, 200], ['federalWithheld', '2 Federal income tax withheld', 1500, 200],
    ['socialSecurityWages', '3 Social security wages', 1100, 280], ['socialSecurityWithheld', '4 Social security tax withheld', 1500, 280],
    ['medicareWages', '5 Medicare wages and tips', 1100, 360], ['medicareWithheld', '6 Medicare tax withheld', 1500, 360],
  ]
  const RIGHT: Record<W2BoxKey, string> = {
    wages: '50,000.00', federalWithheld: '4,000.00', socialSecurityWages: '50,000.00', socialSecurityWithheld: '3,100.00', medicareWages: '50,000.00', medicareWithheld: '725.00',
  }
  /** Page readings as given; each box's cut-out readings from `alone`. */
  const run = async (options: { page?: Partial<Record<W2BoxKey, string | null>>; alone?: Partial<Record<W2BoxKey, string[]>>; dropLabels?: W2BoxKey[]; title?: string } = {}) => {
    const page: Word[] = [word(options.title ?? 'Form W-2 Wage and Tax Statement', 200, 900)]
    const queue: string[] = []
    for (const [key, text, x, y] of LABELS) {
      if (!options.dropLabels?.includes(key)) page.push(word(text, x, y, 340))
      const amount = options.page && key in options.page ? options.page[key] : RIGHT[key]
      if (amount) page.push(word(amount, x + 5, y + 36))
      if (amount && !options.dropLabels?.includes(key)) queue.push(...(options.alone?.[key] ?? Array(4).fill(RIGHT[key])))
    }
    const recognise: Recognise = async (_image, as) => {
      if (as === 'page') return page.map(w => ({ ...w, left: w.left * 0.75, right: w.right * 0.75, top: w.top * 0.75, bottom: w.bottom * 0.75, baseline: w.baseline * 0.75 }))
      if (as === 'cell') return []
      const text = queue.shift()
      return text ? [word(text, 0, 0)] : []
    }
    return readW2Picture(paper, recognise)
  }

  it('fills all six when every reading agrees', async () => {
    expect(valuesOf(await run())).toEqual({ wages: 50_000, federalWithheld: 4_000, socialSecurityWages: 50_000, socialSecurityWithheld: 3_100, medicareWages: 50_000, medicareWithheld: 725 })
  })

  it('one differing reading leaves the box empty and says so', async () => {
    const r = await run({ page: { wages: '5,000.00' } })
    expect(valuesOf(r)).not.toHaveProperty('wages')
    expect(r.ok && r.notes.some(n => n.startsWith('Box 1 was not clear'))).toBe(true)
  })

  it('too few readings leave it empty, even if they agree', async () => {
    const r = await run({ alone: { federalWithheld: ['4,000.00', 'x', 'x', 'x'] } })
    expect(valuesOf(r)).not.toHaveProperty('federalWithheld')
  })

  // Found while building this: with box 6's label unread, its amount was
  // credited to box 5, and every reading of it agreed.
  it('never takes the next column\'s amount when that column\'s label is unread', async () => {
    const r = await run({ page: { medicareWages: null }, dropLabels: ['medicareWithheld'] })
    const values = valuesOf(r)
    expect(values).not.toHaveProperty('medicareWages')
    expect(values).not.toHaveProperty('medicareWithheld')
    expect(values.wages).toBe(50_000)
  })

  it('does not read a box whose column has no known edge', async () => {
    const r = await run({ page: { wages: null }, dropLabels: ['federalWithheld', 'socialSecurityWithheld', 'medicareWithheld'] })
    expect(valuesOf(r)).toEqual({})
  })

  it('flags tax that is not the fixed share of its wages', async () => {
    const r = await run({ page: { socialSecurityWithheld: '8,100.00' }, alone: { socialSecurityWithheld: Array(4).fill('8,100.00') } })
    if (!r.ok) throw new Error(r.reason)
    expect([r.boxes.socialSecurityWages?.confidence, r.boxes.socialSecurityWithheld?.confidence, r.boxes.medicareWages?.confidence]).toEqual(['conflict', 'conflict', 'agreed'])
    expect(r.notes.join()).toContain('6.2%')
  })

  it('refuses something that is not a W-2, and a tiny picture', async () => {
    expect(await run({ title: 'Earnings statement year to date' })).toMatchObject({ ok: false })
    expect(await readW2Picture({ width: 600, height: 400, data: new Uint8Array(240_000) }, async () => [])).toMatchObject({ ok: false })
  })
})

describe('the pieces', () => {
  it('box 6 includes the extra 0.9% above $200,000', () => {
    const box = (value: number): W2BoxRead => ({ value, confidence: 'agreed', seen: [], at: { x: 0, y: 0, right: 0, height: 0, page: 1 } })
    // 300,000 x 1.45% + 100,000 x 0.9% = 4,350 + 900
    const boxes = { medicareWages: box(300_000), medicareWithheld: box(5_250) }
    const notes: string[] = []
    checkShares(boxes, notes)
    expect(notes).toEqual([])
    expect(boxes.medicareWages.confidence).toBe('agreed')
  })

  it('box 4 is checked against boxes 3 and 7 together', () => {
    const box = (value: number): W2BoxRead => ({ value, confidence: 'agreed', seen: [], at: { x: 0, y: 0, right: 0, height: 0, page: 1 } })
    // (30,000 + 10,000) x 6.2% = 2,480
    const flagged = (tips: number) => {
      const notes: string[] = []
      checkShares({ socialSecurityWages: box(30_000), socialSecurityWithheld: box(2_480) }, notes, tips)
      return notes.length
    }
    expect([flagged(10_000), flagged(0), flagged(5_000)]).toEqual([0, 1, 1])
  })

  it('knows print that a ruled line ran through', () => {
    const image: GrayImage = { width: 700, height: 100, data: new Uint8Array(70_000).fill(255) }
    const paint = (x0: number, x1: number, y0: number, y1: number) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) image.data[y * 700 + x] = 0 }
    for (let x = 200; x < 300; x += 20) paint(x, x + 10, 40, 60)
    paint(248, 250, 0, 100)
    const lineless = eraseLines(image)
    const at = (left: number, right: number) => ({ left, right, top: 40, bottom: 60 })
    expect([lineThrough(at(200, 290), image, lineless), lineThrough(at(200, 240), image, lineless)]).toEqual([true, false])
  })

  it.each([
    ['1 Wages, tips, other compensation', 'wages'], ['Wages. tips, othor compensatlon', 'wages'], ['3 Social security wages', 'socialSecurityWages'],
    ['4 Soclal securlty tax withheld', 'socialSecurityWithheld'], ['6 Medicare tax withheld', 'medicareWithheld'],
    ['7 Social security tips', 'socialSecurityTips'], ['7 Soclal security tlps', 'socialSecurityTips'], ['b Employer identification number (EIN)', 'ein'], ["15 State Employer's state ID number", null], ['8 Allocated tips', null], ['16 State wages, tips, etc.', null], ['18 Local wages, tips, etc.', null], ["a Employee's social security number", null],
  ])('label %s -> %s', (text, key) => { expect(labelled(text)).toBe(key) })

  it.each([
    ['63,330.12', '63,330.12'], ['|63,330.12', '63,330.12'], ['$942.67', '942.67'], ['63.330.12', null], ['6,33.12', null], ['63,330', null], ['123-45-6789', null], ['l,330.12', null],
  ])('amount %s -> %s', (text, amount) => { expect(amountText(text)).toBe(amount) })

  /** Rows of short dashes, like lines of print. */
  const print = (): GrayImage => {
    const image: GrayImage = { width: 1000, height: 700, data: new Uint8Array(700_000).fill(255) }
    for (let y = 60; y < 640; y += 40) for (let x = 60; x < 900; x++) if (x % 20 < 11) for (let t = 0; t < 12; t++) image.data[(y + t) * 1000 + x] = 20
    return image
  }
  it('finds the tilt and undoes it', () => {
    const tilted = straighten(print(), -3)
    expect(tiltOf(tilted)).toBeCloseTo(3, 0)
    expect(Math.abs(tiltOf(straighten(tilted, tiltOf(tilted))))).toBeLessThan(0.3)
  })
  it('tells print that runs up the page', () => {
    expect([isSideways(print()), isSideways(quarterTurn(print(), 1)), isSideways(quarterTurn(print(), 3))]).toEqual([false, true, true])
  })
  it('erases a ruled line but keeps the character it crosses', () => {
    const image: GrayImage = { width: 700, height: 100, data: new Uint8Array(70_000).fill(255) }
    for (let x = 0; x < 700; x++) for (const y of [50, 51]) image.data[y * 700 + x] = 0
    for (let y = 39; y < 63; y++) for (let x = 300; x < 304; x++) image.data[y * 700 + x] = 0
    const clean = eraseLines(image)
    expect([clean.data[50 * 700 + 100], clean.data[40 * 700 + 301], clean.data[60 * 700 + 301], clean.data[49 * 700 + 301]]).toEqual([255, 0, 0, 0])
  })
  it('writes a BMP with the top row last', () => {
    const bmp = toBmp({ width: 2, height: 2, data: Uint8Array.from([1, 2, 3, 4]) })
    expect([String.fromCharCode(bmp[0], bmp[1]), ...bmp.slice(-8)]).toEqual(['BM', 3, 4, 0, 0, 1, 2, 0, 0])
  })
  it('the language file is served where the reader asks for it', () => {
    expect(readFileSync('vite.config.ts', 'utf8')).toContain(`"${LANGUAGE_PATH.slice(1)}/eng.traineddata.gz"`)
  })
})
