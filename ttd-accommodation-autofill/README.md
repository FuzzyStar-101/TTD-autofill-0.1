# TTD Accommodation Autofill

A small Chrome extension (Manifest V3, plain HTML/CSS/JS) that reduces typing on the TTD accommodation booking page. It saves your details locally and fills matching text boxes and dropdowns **only when you click a button**.

> Independent personal utility; not affiliated with TTD.

It is a typing-reduction tool, not a booking bot. It never books, never selects dates/rooms/slots, never touches CAPTCHA/OTP/payment fields, never clicks Submit or Confirm, makes no network requests, and keeps all data in `chrome.storage.local` on your browser.

## Folder structure

```
ttd-accommodation-autofill/
├── manifest.json   Extension definition (permissions, popup, content script)
├── fieldmap.js     Saved fields + page-matching rules (edit this to add/fix mappings)
├── content.js      Runs on the TTD page: detects fields, fills them, diagnostics
├── popup.html      Popup markup
├── popup.css       Popup styles
├── popup.js        Popup logic: storage, profiles, backup, messaging
├── icons/          16/48/128 px icons
└── README.md
```

## Install (Windows 10 + Chrome)

1. Unzip the package to a permanent folder (Chrome reads it from there, so do not delete it).
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the `ttd-accommodation-autofill` folder (the one containing `manifest.json`).
5. Pin the extension from the puzzle-piece menu.
6. If the TTD tab was already open, reload it once.

## Using it

1. Open the popup. Enter **General Details** (saved automatically).
2. Click **+ Add** to create occupant profiles. Use ▲ ▼ to reorder, ✎ to edit, ✕ to delete. Tick the radio button of the profile you want to use.
3. Go to the accommodation form on the TTD site and log in yourself.
4. Click **Autofill General Details** or **Autofill Selected Profile**. The result card lists what was filled and what was skipped (and why).
5. For several occupant rows, select a profile and click again: fields that already have a value are never overwritten, so each click fills the next empty row.
6. **Review everything yourself**, then do all booking steps manually.

**Inspect Fields** lists every text/select/textarea control found on the page, with its label, name/id and how it was classified. It never reads or sends field values.

**Backup**: *Export JSON* downloads a file. *Import JSON* opens a box where you paste the JSON or load a file; it is validated before anything is replaced. Backup files contain personal details, so keep them private.

## Testing checklist

- [ ] Extension loads on `chrome://extensions` with no errors; icon appears.
- [ ] Popup opens at about 380px wide; fields save after you stop typing (status says "saved").
- [ ] Invalid email / pincode / age is highlighted and not saved.
- [ ] Add, edit, reorder, select and delete a profile; data survives closing and reopening the popup.
- [ ] Export JSON, change something, then import the file: data is restored. Importing garbage is rejected with a message.
- [ ] On a non-TTD tab the fill buttons are disabled with a hint.
- [ ] On the TTD accommodation form, click **Inspect Fields**: check that the labels shown match what you see on screen.
- [ ] Click **Autofill General Details**: check each filled box and the report for skipped ones.
- [ ] Click **Autofill Selected Profile**; click again with another profile to fill the next row.
- [ ] Confirm CAPTCHA, dates, rooms/slots, payment and the Submit button were not touched.
- [ ] Click a fill button twice: the second click does not overwrite or duplicate.

## Limitations and unverified assumptions

- **Field mappings are unverified.** The TTD page is a JavaScript app that could not be inspected when this was built (its form is not in the public HTML). The rules in `fieldmap.js` are educated guesses based on common label wording. Use **Inspect Fields** on the live form and adjust `fieldmap.js` if something is missed.
- Text inputs, `<textarea>`, native `<select>` and **custom dropdowns** (Gender and Photo ID Proof on the pilgrim form look like custom dropdowns) are handled. For a custom dropdown the extension opens the list and clicks the matching option, as you would. Custom-dropdown support is written for common patterns (`role=combobox/listbox/option`, MUI-style, `.dropdown_scroll`-style) and was tested only on mock pages, so confirm it on the real site. **Radio buttons, checkboxes, date pickers and file uploads are not filled.** Inspect Fields reports how many radios/checkboxes/files exist.
- Forms inside iframes or shadow DOM are not reached.
- A dropdown is filled only if exactly one option clearly matches the saved text (e.g. saved "Aadhaar" matches "Aadhaar Card"). Otherwise it is skipped and reported.
- A custom dropdown is filled only if exactly one visible option matches the saved text (e.g. "Aadhaar" matches "Aadhar Card"). If the list never appears or nothing matches, it is skipped and reported.
- Ambiguous fields (two rules match equally) and fields that look unrelated (e.g. "Father name", "Contact name") are skipped on purpose.
- If a general field matches several boxes (e.g. two address lines), only the first empty one is filled; email is filled in all matching boxes (e.g. confirm-email).
- Profile fill picks the first empty matching field in page order, so it works row by row. If a row's field is not detected, the next click may land in a different row; check the report.
- The site may change its markup at any time; re-check with Inspect Fields.
- Filling uses events that most React/Angular forms accept; if the site does not register a value, click into that box and make a tiny edit.
- Permissions used: `storage` (save data), `scripting` (re-inject the content script into an already-open TTD tab), and host access to `https://ttdevasthanams.ap.gov.in/*` only.
