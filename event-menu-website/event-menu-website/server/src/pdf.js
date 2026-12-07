/**
 * Sign-up sheet PDF generation (pdfkit).
 * One section per dish: dish name, servings reserved/total, then one row
 * per sign-up (name, phone, email if given, sign-up time) — phone first,
 * since the phone number is the guest's identity.
 */
'use strict';

const PDFDocument = require('pdfkit');

function fmtDate(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString();
}

/**
 * @param {object} event  { name, event_date, location }
 * @param {Array} dishes  [{ name, description, total_servings, reservations: [{email, phone, created_at}] }]
 * @returns {Promise<Buffer>} PDF bytes
 */
function buildSignupSheetPdf(event, dishes) {
  return new Promise((resolve, reject) => {
    // compress: false keeps the text streams readable (and the file easy to
    // inspect); sign-up sheets are small, so compression buys nothing here.
    const doc = new PDFDocument({ margin: 50, size: 'A4', compress: false });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(20).text(`Sign-up sheet — ${event.name}`, { underline: true });
    doc.moveDown(0.5);
    if (event.event_date) doc.fontSize(11).text(`Date: ${event.event_date}`);
    if (event.location) doc.fontSize(11).text(`Location: ${event.location}`);
    doc.fontSize(11).text(`Generated: ${new Date().toLocaleString()}`);
    doc.fontSize(11).text(`Servings per person: ${Math.max(1, Number(event.servings_per_person) || 1)}`);
    doc.moveDown();

    let totalReserved = 0;
    let totalServings = 0;
    for (const dish of dishes) {
      const reserved = dish.reservations.length;
      totalReserved += reserved;
      totalServings += Number(dish.total_servings) || 0;
      doc.fontSize(14).text(`${dish.name}  —  ${reserved} of ${dish.total_servings} servings taken`);
      if (dish.description) doc.fontSize(10).fillColor('#555').text(dish.description).fillColor('#000');
      doc.moveDown(0.25);
      if (reserved === 0) {
        doc.fontSize(11).fillColor('#666').text('No sign-ups yet.').fillColor('#000');
      } else {
        dish.reservations.forEach((r, i) => {
          const parts = [];
          if (r.name) parts.push(r.name);
          if (r.phone) parts.push(r.phone);
          if (r.email) parts.push(r.email);
          parts.push(fmtDate(r.created_at));
          doc.fontSize(11).text(`${i + 1}.  ${parts.join('   •   ')}`);
        });
      }
      doc.moveDown();
    }

    doc.fontSize(12).text(`Total: ${totalReserved} of ${totalServings} servings taken across ${dishes.length} dish(es).`);
    doc.end();
  });
}

module.exports = { buildSignupSheetPdf };
