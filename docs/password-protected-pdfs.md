# Password-protected PDFs (e-Aadhaar, e-PAN, bank statements)

Many official PDFs in India arrive locked with a password:

| Document | Usual password format |
|---|---|
| e-Aadhaar (UIDAI) | First 4 letters of the name in CAPITALS + year of birth, e.g. `RAME1961` |
| e-PAN (NSDL / UTIITSL) | Date of birth as `DDMMYYYY` |
| Bank and card statements | Varies: often part of the name + date of birth, or customer ID. Check the bank's email. |
| Utility bills | Sometimes the consumer / account number |

Kagaz asks for the password **once**, checks it in your browser, and then gives you two ways to make the document print quickly:

| Choice | What's stored | Printing |
|---|---|---|
| **Save an unlocked copy** (default) | Printable pages, rendered at about 200 dpi. Also the original locked PDF and its password, unless you untick them. | Instant, like any photo. |
| **Keep it locked, remember the password** | The original PDF exactly as downloaded, plus its password (encrypted). | Kagaz opens the PDF with the saved password while building the print job, in the browser. No typing. |

Pick **unlocked copy** when you mostly print it. Pick **keep locked** when you need to hand over the original digitally signed file (some offices ask for the e-Aadhaar PDF itself) and still want one-tap printing.

Already uploaded a locked PDF? Open the document and press **Unlock to print** on it (editors and admins); the same two choices appear. Anyone with access to the vault can see a remembered password with **Show PDF password**, and each view is logged in **Settings › Activity**.

## Privacy

The PDF is opened and rendered on your device, never on the server. The server receives the printable page images (unlocked copy) or the original file, plus the password only if you chose to remember it. It is stored encrypted with `MASTER_KEY`. If the server ever receives a locked PDF (for example through the API), it detects that and stores the PDF as locked rather than failing.

## Why page images and not an unlocked PDF?

Browsers can open protected PDFs but can't re-save them without the protection. Rendering pages at 200 dpi gives sharp prints (A4 at 200 dpi is 1654 × 2339 pixels) while keeping the whole unlock on your device. The original, with its digital signature, can be kept alongside.
