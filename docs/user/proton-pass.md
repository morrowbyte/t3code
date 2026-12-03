# Fill browser logins with Proton Pass

In the desktop app's integrated browser, focus a login field and click the **Proton Pass** key
in the browser toolbar. Search by login or vault name. Logins already linked to this site appear
first when opening the picker. Exact login names come first in search results. Use the arrow keys and Enter, or click a row. For a new login, **Fill once** does not save
a link; **Remember & fill** saves the association for the exact origin and profile. Previously
linked logins fill in one step. This link is your selection in Crew, not a match
against an entry’s saved website in Proton Pass. Check the displayed origin before linking
an item. The form is never submitted automatically.

For a non-localhost HTTP page, Crew shows the exact origin and asks you to confirm the unencrypted
connection before linking or reading credentials. Cancelling leaves the fields and links unchanged.

The integration requires a stable Proton Pass CLI 2.x release (2.4.2 or newer) installed and
already signed in on that desktop.
Its session is separate from the Proton Pass desktop app. If it is locked or signed out, unlock
or sign in to the CLI yourself, then try again.

Sharing and agent access pause before credential retrieval and remain paused after filling.
When you're done, reopen the picker and choose **Clear fields & resume**. Use **Manage links** to
remove an association without deleting the Proton Pass item, clearing fields or resuming sharing.

Autofill supports a visible main-frame form with one password field and an optional username/email field.
On a password-only login, Crew fills only the password.
Incognito profiles, frames, agent-owned tabs, remote viewers, recordings and open browser
developer tools cannot use this native fill. If the page replaces fields during filling or
clearing, sharing stays paused; close the tab if it cannot be cleared. Web and mobile clients do
not read the desktop's vault.
