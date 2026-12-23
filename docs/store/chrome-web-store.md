# Chrome Web Store listing

**Summary.** Fill job applications with what you approved in Plainhand, and send an employer's
questions to it. It never submits for you.

**Single purpose.** Fill job application forms with answers and files the user approved in the
Plainhand app on the same computer.

| Permission | Justification |
| --- | --- |
| `activeTab` | Read or fill the job page in the open tab after the user clicks a button in the popup. |
| `scripting` | Run the packaged form helper in that tab. No remote code. |
| `storage` | Keep the app's local address and the key for this browser. |
| `http://127.0.0.1/*` | Talk to the Plainhand app on the same computer. |
| Optional application sites | Asked for one site at a time, when an employer's page embeds its form from there. |

**Data.** The extension handles website content and personally identifying information. It sends them
only to the Plainhand app on the same computer and, on the user's click, into the form in front of them.

**For reviewers.** Install the desktop app, add any resume, press Connect in the popup and allow the
matching number in the app.
