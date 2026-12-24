/**
 * The boxes of a saved 1099-INT or 1099-DIV.
 *
 * `amounts` are the boxes the estimate uses. `others` are the ones it does not
 * use but must still know about: an amount in some of them means the Form 1040
 * made here would be wrong. src/lib/tax/f1099Boxes.ts is the source of both
 * lists, and savedForms1099.test.ts (frontend) fails if they differ.
 *
 * No requires here: the frontend suite reads this file without backend packages.
 */
module.exports = {
  interest: {
    amounts: ['interest', 'treasury', 'federalWithheld', 'taxExempt'],
    others: ['2', '6', '9', '10', '11', '12'],
  },
  dividends: {
    amounts: ['ordinary', 'qualified', 'capitalGain', 'federalWithheld', 'exemptInterest'],
    others: ['2b', '2c', '2d', '3', '5', '7', '9', '10', '13'],
  },
};
