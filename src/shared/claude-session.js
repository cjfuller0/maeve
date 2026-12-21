// Which Claude Code conversation a pane holds, decided from hook events.
// Shared by the renderer (which owns pane state) and the tests.
//
// Two things used to lose a pane's conversation:
//  - Claude can start an empty session (no transcript yet) and its hooks report the
//    new id: a different id is only taken once it has a transcript.
//  - Claude processes still dying when Maeve is relaunched send SessionEnd to the new
//    Maeve: only a deliberate exit (/exit, reason prompt_input_exit) forgets the id.

const SID_RE = /^[0-9A-Za-z-]{8,64}$/;

function validSid(sid) {
  return typeof sid === "string" && SID_RE.test(sid);
}

/**
 * @param {string|null} current  the pane's saved session id
 * @param {{sid:string, ended:boolean, reason?:string, transcript:boolean}} ev
 * @param {boolean} quitting
 * @returns {{next: string|null, changed: boolean, note: string}}
 */
function decide(current, ev, quitting) {
  const { sid, ended, reason, transcript } = ev;
  if (!validSid(sid)) return { next: current, changed: false, note: "invalid session id" };
  if (ended) {
    if (current === sid && reason === "prompt_input_exit" && !quitting) {
      return { next: null, changed: true, note: "forgot (user exited claude)" };
    }
    return { next: current, changed: false, note: `kept after SessionEnd (reason=${reason}, quitting=${quitting})` };
  }
  if (current === sid) return { next: current, changed: false, note: "" };
  if (current == null || transcript) {
    return { next: sid, changed: true, note: `saved (was ${current})` };
  }
  return { next: current, changed: false, note: `ignored: no transcript yet, keeping ${current}` };
}

module.exports = { validSid, decide };
