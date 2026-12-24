// @vitest-environment node
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { jsPDF } from 'jspdf'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { createWorker } from 'tesseract.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parse1099 } from '../tax/f1099Parse'
import { together } from '../tax/f1099File'
import { read1099Picture } from '../tax/f1099Scan'
import type { Form1099Found, Read1099 } from '../tax/f1099Boxes'
import { boxesToType, draftFrom, hasBlockingBox, notChecked, otherBoxNotes, sameForm, statementsFrom } from '../tax/investmentDrafts'
import { extractTextItems, TooManyPages, type PdfJsLike } from '../tax/w2Pdf'
import { parseW2 } from '../tax/w2Parse'
import { readW2Picture } from '../tax/w2Scan'
import { toGray, type GrayImage } from '../tax/w2Image'
import { recogniserFrom, type OcrWorker } from '../tax/w2Ocr'

const fixture = (name: string) => path.resolve('src/lib/__tests__/fixtures/f1099', name)
const itemsOf = (data: Uint8Array, all = 60) => extractTextItems(data, pdfjs as unknown as PdfJsLike, all)
const good = <P,>(r: Read1099<P>) => {
  if (r.ok === false) throw new Error(r.reason)
  return r
}

/** A statement that lists its boxes: each row is [label, amount], placed as a broker prints it. */
const statement = async (rows: Array<[string, string?]>, { right = 330, title = '2025 Form 1099 Consolidated Statement', step = 12 } = {}) => {
  const doc = new jsPDF({ unit: 'pt', format: 'letter' })
  doc.setFontSize(12).text(title, 40, 40)
  doc.setFontSize(8)
  rows.forEach(([label, amount], i) => {
    doc.text(label, 40, 70 + step * i)
    if (amount) doc.text(amount, 40 + right, 70 + step * i, { align: 'right' })
  })
  return parse1099(await itemsOf(new Uint8Array(doc.output('arraybuffer'))))
}

// Both PDFs are the IRS's own form (Rev. January 2024) with invented amounts.
describe('the IRS form as a PDF', () => {
  it('1099-INT: amounts, payer and year; the empty boxes are simply empty', async () => {
    const r = good(parse1099(await itemsOf(new Uint8Array(readFileSync(fixture('interest.pdf'))))))
    expect(r).toEqual({ ok: true, year: 2025, notes: [], forms: [{
      kind: 'interest', payer: 'First Harbor Bank', boxes: { interest: 25_308.3, treasury: 8_612.68, taxExempt: 5_321.84 }, unread: [], others: [], notes: [],
    }] })
  })

  it('1099-DIV: a two-digit year, and the boxes the estimate cannot use', async () => {
    const r = good(parse1099(await itemsOf(new Uint8Array(readFileSync(fixture('dividends.pdf'))))))
    expect(r.year).toBe(2025)
    expect(r.forms).toEqual([{
      kind: 'dividends', payer: 'Bay Street Brokerage LLC', unread: [], notes: [],
      boxes: { ordinary: 37_454.28, qualified: 26_450.37, federalWithheld: 155.39, exemptInterest: 749.68 },
      others: [{ box: '2b', effect: 'blocks', value: 65.99 }, { box: '2c', effect: 'blocks', value: 37.22 }, { box: '2d', effect: 'blocks', value: 22.81 }],
    }])
    // Printed on the form, and never read.
    expect(JSON.stringify(r)).not.toMatch(/6789|000123456789|Mensah/)
  })
})

describe('a broker\'s statement', () => {
  const DIV: Array<[string, string?]> = [
    ['1a- Total ordinary dividends (includes lines 1b, 5, 2e)', '1,200.00'], ['1b- Qualified dividends', '900.50'], ['2a- Total capital gain distributions', '0.00'],
    ['3- Nondividend distributions', '42.00'], ['4- Federal income tax withheld', '10.00'], ['5- Section 199A dividends', '7.77'], ['7- Foreign tax paid', '31.41'], ['12- Exempt-interest dividends (includes line 13)', '0.00'],
  ]
  const INT: Array<[string, string?]> = [['1- Interest income', '55.25'], ['3- Interest on US Savings Bonds & Treasury obligations', '0.00'], ['4- Federal income tax withheld', '2.00'], ['8- Tax-exempt interest', '0.00']]

  it('reads both forms, each with its own box 4, and names the form it does not read', async () => {
    const r = good(await statement([...DIV, ['1099-INT Interest income'], ...INT, ['1099-MISC Miscellaneous information'], ['2- Royalties', '99.00'], ['4- Federal income tax withheld', '43.21']]))
    expect(r.forms.map(f => [f.kind, f.boxes])).toEqual([
      ['interest', { interest: 55.25, federalWithheld: 2 }],
      ['dividends', { ordinary: 1_200, qualified: 900.5, federalWithheld: 10 }],
    ])
    expect(r.forms[1].others).toEqual([{ box: '3', effect: 'basis', value: 42 }, { box: '5', effect: 'lowers', value: 7.77 }, { box: '7', effect: 'lowers', value: 31.41 }])
    expect(r.year).toBe(2025)
    expect(r.notes.join()).toContain('1099-MISC')
  })

  it('ignores a list of payments headed with the same words', async () => {
    const r = good(await statement([...DIV, ['Detail'], ['Qualified dividends', '225.00'], ['Total ordinary dividends', '300.00']]))
    expect(r.forms[0].boxes).toMatchObject({ ordinary: 1_200, qualified: 900.5 })
  })

  it('a label, its dots and its amount in one piece of text', async () => {
    const r = good(await statement([['1a Total ordinary dividends ....... $1,234.56'], ['1b Qualified dividends .......900.10'], ['2a Total capital gain 12.00']]))
    expect(r.forms[0].boxes).toEqual({ ordinary: 1_234.56, qualified: 900.1, capitalGain: 12 })
  })

  it.each([['1,234'], ['1500'], ['(5.00)'], ['$12'], ['4.5']])('an amount written as %s is left to be typed, not dropped', async odd => {
    for (const rows of [[['1a Total ordinary dividends', odd]], [[`1a Total ordinary dividends ${odd}`]]] as Array<Array<[string, string?]>>) {
      const r = good(await statement([...rows, ['1b Qualified dividends', '50.00']]))
      expect([odd, r.forms[0].unread, r.forms[0].boxes]).toEqual([odd, ['ordinary'], { qualified: 50 }])
    }
  })

  it('two accounts with different amounts: neither is chosen', async () => {
    const r = good(await statement([['1a Total ordinary dividends', '100.00'], ['1b Qualified dividends', '50.00'], ['Second account'], ['1a Total ordinary dividends', '700.00'], ['1b Qualified dividends', '50.00']]))
    expect(r.forms[0]).toMatchObject({ boxes: { qualified: 50 }, unread: ['ordinary'] })
    expect(r.forms[0].notes[0]).toContain('100.00 and 700.00')
  })

  it('says which boxes the file does not show', async () => {
    const r = good(await statement([['1 Interest income', '5.00'], ['4 Federal income tax withheld', '0.00']]))
    expect(r.forms[0].notes).toEqual(['This file does not show box 3, 8. Fill in any that your form has.'])
  })

  it('an amount that belongs to no box is reported', async () => {
    const doc = new jsPDF({ unit: 'pt', format: 'letter' })
    doc.setFontSize(8)
    doc.text('Form 1099-INT', 40, 40)
    doc.text('1 Interest income', 40, 70); doc.text('100.00', 60, 82)
    doc.text('480.66', 480, 90)
    doc.text('3 Interest on U.S. Savings Bonds and Treasury obligations', 40, 110); doc.text('20.00', 60, 122)
    const r = good(parse1099(await itemsOf(new Uint8Array(doc.output('arraybuffer')))))
    expect(r.forms[0].boxes).toEqual({ interest: 100, treasury: 20 })
    expect(r.forms[0].notes.join()).toContain('480.66')
  })

  it('a revision date is not the year', async () => {
    expect(good(await statement(INT, { title: 'Form 1099-INT (Rev. January 2024)' })).year).toBeNull()
  })
})

describe('what is refused', () => {
  it('nothing to read, a W-2, and a file too long', async () => {
    expect(await statement(DIV_EMPTY)).toMatchObject({ ok: false })
    expect(await statement([['Hello', '5.00']], { title: 'A letter' })).toMatchObject({ ok: false, reason: expect.stringContaining('does not look like') })
    expect(await statement([['1 Wages, tips, other compensation', '5.00']], { title: 'W-2 Wage and Tax Statement 2025' })).toMatchObject({ ok: false, reason: expect.stringContaining('W-2') })
    const long = new jsPDF()
    for (let i = 0; i < 3; i++) long.addPage()
    await expect(itemsOf(new Uint8Array(long.output('arraybuffer')), 3)).rejects.toBeInstanceOf(TooManyPages)
  })
  const DIV_EMPTY: Array<[string, string?]> = [['1a Total ordinary dividends', '0.00'], ['1b Qualified dividends', '0.00']]

  it('the W-2 upload sends a 1099 to the right place', async () => {
    expect(parseW2(await itemsOf(new Uint8Array(readFileSync(fixture('interest.pdf')))))).toMatchObject({ ok: false, reason: expect.stringContaining('Interest and dividends') })
  })
})

// The IRS form with invented amounts, printed and photographed badly on
// purpose. The amounts here are those that were printed.
describe('pictures through the real recogniser', () => {
  let worker: Awaited<ReturnType<typeof createWorker>>
  beforeAll(async () => {
    worker = await createWorker('eng', 1, { langPath: path.resolve('node_modules/@tesseract.js-data/eng/4.0.0_best_int'), cacheMethod: 'none' })
  }, 30_000)
  afterAll(async () => { await worker.terminate() })
  const picture = async (file: string) => {
    const image = await loadImage(file)
    const canvas = createCanvas(image.width, image.height)
    canvas.getContext('2d').drawImage(image, 0, 0)
    return toGray(canvas.getContext('2d').getImageData(0, 0, image.width, image.height).data, image.width, image.height)
  }
  const recognise = () => recogniserFrom(worker as unknown as OcrWorker, bmp => Buffer.from(bmp))

  it('a tilted scan: every amount, and 0.00 as nothing', async () => {
    const [form] = good(await read1099Picture(await picture(fixture('dividends.jpg')), recognise())).forms
    expect(form).toMatchObject({
      kind: 'dividends', payer: 'Bay Street Brokerage LLC', unread: [],
      boxes: { ordinary: 50_374.44, qualified: 50_374.44, federalWithheld: 449.33, exemptInterest: 732.48 },
      others: [{ box: '3', effect: 'basis', value: 549.04 }, { box: '5', effect: 'lowers', value: 641.89 }],
    })
    // The empty boxes are shown too, so that a missed amount can be seen.
    expect(Object.keys(form.snippets!).sort()).toEqual(['capitalGain', 'exemptInterest', 'federalWithheld', 'ordinary', 'qualified'])
  }, 60_000)

  // Found while building this: 447.52 printed over the "$" was read, by every
  // reading, as 47.52, and box 9's 423.68 as 23.68.
  it('leaves an amount that begins on top of the "$" to be typed', async () => {
    const [form] = good(await read1099Picture(await picture(fixture('over-dollar.jpg')), recognise())).forms
    expect([form.boxes, form.unread]).toEqual([{}, ['ordinary']])
    expect(form.others.map(o => [o.box, o.value])).toEqual([['2c', null], ['2d', null], ['5', null], ['9', null], ['13', null]])
  }, 60_000)

  // A "1" hides on a "$": 159.87 was read, by every reading, as 59.87.
  it('sees a thin digit printed over the "$"', async () => {
    const [form] = good(await read1099Picture(await picture(fixture('one-over-dollar.jpg')), recognise())).forms
    expect([form.boxes.exemptInterest, form.unread.includes('exemptInterest')]).toEqual([undefined, true])
    expect(form.others.find(o => o.box === '13')).toEqual({ box: '13', effect: 'blocks', value: null })
  }, 60_000)

  it('one reading in four that differs leaves the box to be typed', async () => {
    const real = recognise()
    let n = 0
    const r = good(await read1099Picture(await picture(fixture('dividends.jpg')), async (image, as) => {
      const words = await real(image, as)
      return as === 'amount' && n++ % 4 === 1 ? words.map(w => ({ ...w, text: w.text.replace(/\d$/, d => String((Number(d) + 1) % 10)) })) : words
    }))
    expect([r.forms[0].boxes, r.forms[0].unread]).toEqual([{}, ['ordinary', 'qualified', 'capitalGain', 'federalWithheld', 'exemptInterest']])
  }, 60_000)

  // Boxes 1, 3 and 8 hold amounts, printed too high or low; box 8 used to be read as empty.
  it('trusts no empty box when the print has slipped out of its boxes', async () => {
    const [form] = good(await read1099Picture(await picture(fixture('slipped.jpg')), recognise())).forms
    const printed: Record<string, number> = { interest: 25_308.3, treasury: 8_612.68, taxExempt: 5_321.84 }
    for (const key of Object.keys(printed)) expect([key, form.unread.includes(key) || form.boxes[key] === printed[key]]).toEqual([key, true])
    expect(form.unread).toContain('federalWithheld')
  }, 60_000)

  it('refuses a W-2 and a tiny picture; the W-2 reader refuses a 1099', async () => {
    const w2 = await picture(path.resolve('src/lib/__tests__/fixtures/w2/tips2026.jpg'))
    expect(await read1099Picture(w2, recognise())).toMatchObject({ ok: false })
    expect(await readW2Picture(await picture(fixture('dividends.jpg')), recognise())).toMatchObject({ ok: false })
    expect(await read1099Picture({ width: 400, height: 300, data: new Uint8Array(120_000) } as GrayImage, recognise())).toMatchObject({ ok: false })
  }, 120_000)
})

describe('from the file to the card', () => {
  const found = (change: Partial<Form1099Found> = {}): Form1099Found => ({ kind: 'dividends', payer: 'Bay Street', boxes: { ordinary: 1_200, qualified: 900.5 }, unread: [], others: [], notes: [], ...change })
  const card = (change: Partial<Form1099Found> = {}) => draftFrom(1, found(change), { file: 'a.pdf', source: 'PDF', year: 2025, notes: [], snippets: {} })
  const ticked = (d: ReturnType<typeof card>, year: number) => ({ ...d, fill: { ...d.fill!, confirmedFor: year } })

  it('fills the same amounts the estimate counts', () => {
    expect(card().boxes).toEqual({ ordinary: '1,200.00', qualified: '900.50' })
    expect(statementsFrom([card()]).dividends).toEqual([{ payer: 'Bay Street', ordinary: 1_200, qualified: 900.5, capitalGain: 0, federalWithheld: 0, exemptInterest: 0 }])
  })

  it('counts only once ticked, for the tax year ticked, with nothing left to type', () => {
    expect(notChecked(card(), 2025)).toBe(true)
    expect(notChecked(ticked(card(), 2025), 2025)).toBe(false)
    expect(notChecked(ticked(card(), 2025), 2026)).toBe(true)
    const partly = ticked(card({ unread: ['capitalGain'] }), 2025)
    expect(boxesToType(partly).map(b => b.box)).toEqual(['2a'])
    expect(notChecked(partly, 2025)).toBe(true)
    expect(notChecked({ ...partly, boxes: { ...partly.boxes, capitalGain: '0' } }, 2025)).toBe(false)
  })

  it('knows a form that is already there', () => {
    expect(sameForm(card(), { ...card(), id: 2, payer: ' bay street ' })).toBe(true)
    expect(sameForm(card(), card({ boxes: { ordinary: 1_200, qualified: 900 } }))).toBe(false)
    expect(sameForm(card(), card({ payer: 'Other' }))).toBe(false)
  })

  it('says what the other boxes mean', () => {
    const notes = otherBoxNotes(card({ others: [{ box: '2d', effect: 'blocks', value: 22.81 }, { box: '13', effect: 'blocks', value: null }, { box: '7', effect: 'lowers', value: 31.41 }] }))
    expect(notes.map(n => n.warning)).toEqual([true, false])
    expect(notes[0].text).toContain('box 2d (collectibles (28%) gain: 22.81) and box 13')
    expect(notes[1].text).toContain('box 7 (foreign tax paid: 31.41)')
    expect(hasBlockingBox([card({ others: [{ box: '2d', effect: 'blocks', value: null }] })])).toBe(true)
    expect(hasBlockingBox([card({ others: [{ box: '7', effect: 'lowers', value: 5 }] })])).toBe(false)
  })

  it('scanned copies of one form become one, and two forms stay two', () => {
    const page = (change: Partial<Form1099Found>) => ({ ok: true, year: null, notes: [], forms: [found(change)] }) as unknown as Read1099<GrayImage>
    const boxesOf = (r: Read1099<GrayImage>) => good(r).forms.map(f => f.boxes)
    expect(boxesOf(together([page({ boxes: { ordinary: 1_200 }, unread: ['qualified'] }), page({})]))).toEqual([{ ordinary: 1_200, qualified: 900.5 }])
    expect(boxesOf(together([page({}), page({ boxes: { ordinary: 5, qualified: 5 } })]))).toHaveLength(2)
    expect(boxesOf(together([page({}), page({ kind: 'interest' })]))).toHaveLength(2)
    expect(good(together([page({}), { ok: false, reason: 'x' }])).notes.join()).toContain('could not be read')
    expect(together([{ ok: false, reason: 'x' }])).toEqual({ ok: false, reason: 'x' })
  })
})
