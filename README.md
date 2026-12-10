# Secret Santa

A Christmas draw that stays a surprise, including for the person who sets it up.

Live site: [https://anup-khanal.github.io/secret-santa/](https://anup-khanal.github.io/secret-santa/)

## Blind draw

This is the one where nobody running the draw can see the matches.

1. Enter the guest list and share the invite link.
2. Each person opens it on their own phone, taps their name, and sends back a **claim code**.
3. Paste those codes and seal the draw. You get one link per person.
4. They open their link and see only the person they are buying for.

A claim code is a public lock. The matching private key never leaves that person's phone, so the envelopes cannot be opened by anyone else — not by the organizer, and not by GitHub. The page never uploads names or results. Assignment links keep the secret in the URL fragment (`#...`), which browsers do not send to the server.

Guests can add an optional gift hint when they claim ("size M, loves dark chocolate"). It rides inside their claim code and appears in their Santa's envelope. Whoever collects claim codes can read hints, but hints say nothing about who drew whom.

The organizer can set a budget and an exchange date; both show on the invite and on every envelope. While collecting, the page counts claims, flags a name that sent two different codes, and copies a reminder for anyone still waiting.

Save the recovery code somewhere private if you might open the envelope on a different phone. Don't post that code.

## Party envelopes

For a room where one person can hand out links. The page hides the matches, but anyone who opens a link can read that one name. Skip this if you want to be surprised too.

## Why this isn't a GitHub secret

GitHub Actions secrets are not available to a GitHub Pages site. Putting a decryption key in the page would publish it. The blind draw uses a key generated on each guest's phone instead, so there is nothing in the repository that can reveal a match.

## Run it locally

```bash
python3 -m http.server 4173
```

Open [http://localhost:4173](http://localhost:4173). Modules need a local server; opening the file directly will not run the draw.

```bash
node scripts/check.mjs
```
