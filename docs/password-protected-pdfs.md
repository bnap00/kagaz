# Password-protected PDFs (e-Aadhaar, e-PAN, bank statements)

Many official PDFs in India arrive locked with a password:

| Document | Usual password format |
|---|---|
| e-Aadhaar (UIDAI) | First 4 letters of the name in CAPITALS + year of birth, e.g. `RAME1961` |
| e-PAN (NSDL / UTIITSL) | Date of birth as `DDMMYYYY` |
| Bank and card statements | Varies: often part of the name + date of birth, or customer ID. Check the bank's email. |
| Utility bills | Sometimes the consumer / account number |

A locked PDF can't be merged into a print job, and nobody wants to look up the password every time. So Kagaz unlocks it **once**:

1. Add the PDF as usual. Kagaz notices it's locked and asks for the password, with a hint for the document type.
2. The PDF is opened **in your browser** with pdf.js. Each page is rendered at print quality (about 200 dpi) and saved as a normal printable page.
3. Optional, and on by default:
   - **Keep the original locked PDF.** Useful when an office wants the digitally signed file itself. It's stored, marked as locked, and left out of print jobs automatically.
   - **Remember the password.** It's stored encrypted, so family members can open the original later (**Show PDF password** on the document; each reveal is logged).

Already uploaded a locked PDF? Open the document and press **Unlock to print** on it.

## Privacy

The password and the decrypted content are handled on your device. The server receives only the printable page images, plus the password if you chose to remember it. If the server ever receives a locked PDF (for example through the API), it detects that and stores the PDF as locked rather than failing.

## Why page images and not an unlocked PDF?

Browsers can open protected PDFs but can't re-save them without the protection. Rendering pages at 200 dpi gives sharp prints (A4 at 200 dpi is 1654 × 2339 pixels) while keeping the whole unlock on your device. The original, with its digital signature, can be kept alongside.
