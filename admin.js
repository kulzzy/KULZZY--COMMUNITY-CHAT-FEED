/* =====================================================
   KULZZY UNIVERSAL LEADERSHIP CHALLENGE
   PRIVATE ADMINISTRATION SYSTEM
   VERSION 2.0 — WORKER CONNECTED

   Preserves:
   - Existing Firebase project
   - Existing administrator UID
   - Existing App Check configuration
   - Existing admin.html element IDs

   Private vote records are NOT read directly
   from Firebase by this admin page.
   ===================================================== */

import {
  initializeApp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";

import {
  initializeAppCheck,
  ReCaptchaEnterpriseProvider,
  getToken
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app-check.js";

import {
  getDatabase,
  ref,
  get,
  set,
  onValue
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

import {
  getAuth,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";


/* =====================================================
   1. EXISTING FIREBASE CONFIGURATION
   ===================================================== */

const firebaseConfig = {
  apiKey: "AIzaSyBH85NGWsSAK5cubbPdnmunwYZFZpj_CB0",
  authDomain: "kulzzy-radio-chat.firebaseapp.com",
  databaseURL: "https://kulzzy-radio-chat-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "kulzzy-radio-chat",
  storageBucket: "kulzzy-radio-chat.firebasestorage.app",
  messagingSenderId: "510100635134",
  appId: "1:510100635134:web:9d3b2e983eb6e9a385d4af"
};

const app = initializeApp(firebaseConfig);

const appCheck = initializeAppCheck(app, {
  provider: new ReCaptchaEnterpriseProvider(
    "6LcvSTMuAAAAAG1RmqKbB2dGD9edKwKjqtUE90Ap"
  ),
  isTokenAutoRefreshEnabled: true
});

const db = getDatabase(app);
const auth = getAuth(app);


/* =====================================================
   2. ADMINISTRATOR AND WORKER CONFIGURATION
   ===================================================== */

const ADMIN_UID = "J5bniEYbkIaDLmn4RPBbAC7crf23";

const WORKER_URL =
  "https://kulzzy-leadership-votes.donshangti2.workers.dev";

let currentUser = null;
let votingClosed = false;
let latestRankings = [];
let latestTotals = {};
let statusUnsubscribe = null;


/* =====================================================
   3. DATE
   ===================================================== */

function getNigeriaDate() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());

  const values = {};

  parts.forEach(part => {
    values[part.type] = part.value;
  });

  return `${values.year}-${values.month}-${values.day}`;
}

let today = getNigeriaDate();

document.getElementById("adminDate").textContent =
  "World date: " + today;


/* =====================================================
   4. HTML HELPERS
   ===================================================== */

function el(id) {
  return document.getElementById(id);
}

function message(id, value) {
  const node = el(id);

  if (node) {
    node.textContent = value;
  }
}

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function requireAdmin() {
  if (!currentUser || currentUser.uid !== ADMIN_UID) {
    throw new Error("Administrator access is required.");
  }
}


/* =====================================================
   5. SECURE CLOUDFLARE WORKER REQUEST
   ===================================================== */

async function workerRequest(route, options = {}) {
  requireAdmin();

  const idToken = await currentUser.getIdToken(true);
  const appCheckResult = await getToken(appCheck);

  if (!appCheckResult || !appCheckResult.token) {
    throw new Error("App verification could not be completed.");
  }

  const response = await fetch(
    `${WORKER_URL}${route}`,
    {
      method: options.method || "GET",
      headers: {
        "Authorization": `Bearer ${idToken}`,
        "X-Firebase-AppCheck": appCheckResult.token,
        "Content-Type": "application/json"
      },
      body: options.body !== undefined
        ? JSON.stringify(options.body)
        : undefined,
      cache: "no-store"
    }
  );

  let result;

  try {
    result = await response.json();
  } catch {
    throw new Error(
      "The voting Worker returned an invalid response."
    );
  }

  if (!response.ok) {
    throw new Error(
      result.error ||
      `Voting Worker request failed (${response.status}).`
    );
  }

  if (result.success === false) {
    throw new Error(
      result.error || "The voting Worker rejected the request."
    );
  }

  return result;
}


/* =====================================================
   6. VOTING STATUS
   ===================================================== */

function listenToVotingStatus() {
  if (statusUnsubscribe) {
    statusUnsubscribe();
    statusUnsubscribe = null;
  }

  statusUnsubscribe = onValue(
    ref(db, `leadershipDailySettings/${today}/closed`),

    snapshot => {
      votingClosed = snapshot.val() === true;

      message(
        "votingStatus",
        votingClosed
          ? "🔴 VOTING IS CLOSED"
          : "🟢 VOTING IS OPEN"
      );
    },

    error => {
      message(
        "votingStatus",
        "Unable to check voting status: " + error.message
      );
    }
  );
}


/* =====================================================
   7. LEADERSHIP TITLES
   ===================================================== */

function getLeadershipTitle(rank) {
  if (rank === 1) {
    return "🥇 Universal President of the Day";
  }

  if (rank === 2) {
    return "🥈 Universal Vice President of the Day";
  }

  if (rank === 3) {
    return "🥉 Universal Senate President of the Day";
  }

  if (rank >= 4 && rank <= 1003) {
    return `LGC No. ${rank - 3}`;
  }

  return "Community Member";
}


/* =====================================================
   8. LOAD PRIVATE TOTALS FROM CLOUDFLARE
   ===================================================== */

async function loadPrivateTotals() {
  const result = await workerRequest(
    `/totals?date=${encodeURIComponent(today)}`
  );

  if (!result.success || !result.totals) {
    throw new Error(
      "The Worker did not return valid vote totals."
    );
  }

  latestTotals = result.totals;

  return latestTotals;
}


/* =====================================================
   9. CALCULATE RANKINGS
   ===================================================== */

async function calculateRankings() {
  requireAdmin();

  const [entriesSnapshot, totals] = await Promise.all([
    get(ref(db, `leadershipDailyEntries/${today}`)),
    loadPrivateTotals()
  ]);

  const entries = entriesSnapshot.val() || {};

  const rankings = Object.entries(entries)
    .map(([uid, person]) => ({
      uid,
      name: person.name || "",
      username: person.username || "",
      photo: person.photo || "",
      votes: Number(totals[uid] || 0)
    }))
    .sort((a, b) =>
      b.votes - a.votes ||
      a.name.localeCompare(b.name)
    )
    .map((person, index) => {
      const rank = index + 1;

      return {
        ...person,
        rank,
        title: getLeadershipTitle(rank)
      };
    });

  latestRankings = rankings;

  return {
    date: today,
    closed: votingClosed,
    updatedAt: Date.now(),
    totalContestants: rankings.length,
    rankings
  };
}


/* =====================================================
   10. DISPLAY RANKINGS
   ===================================================== */

function displayRankings(rankings) {
  const container = el("adminResults");

  if (!container) return;

  if (!rankings.length) {
    container.textContent = "No contestants have registered today.";
    return;
  }

  container.innerHTML = rankings.map(person => `
    <div class="result">
      <strong>
        #${person.rank} — ${escapeHTML(person.name)}
      </strong>

      <div class="small">
        ${escapeHTML(person.title)}
      </div>

      <div class="status">
        ${Number(person.votes)} votes
      </div>
    </div>
  `).join("");
}


/* =====================================================
   11. VIEW PRIVATE VOTE TOTALS
   ===================================================== */

async function viewVotes() {
  const button = el("viewVotes");

  try {
    requireAdmin();

    if (button) {
      button.disabled = true;
      button.textContent = "LOADING TOTALS...";
    }

    message("adminMessage", "Loading protected vote totals...");

    const result = await calculateRankings();

    displayRankings(result.rankings);

    message(
      "adminMessage",
      `Private vote totals loaded successfully.
Contestants: ${result.totalContestants}
Date: ${today}`
    );

  } catch (error) {
    console.error("View totals error:", error);

    message(
      "adminMessage",
      "Unable to load vote totals: " + error.message
    );

  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = "VIEW PRIVATE VOTE TOTALS";
    }
  }
}


/* =====================================================
   12. PUBLISH OFFICIAL RESULTS
   ===================================================== */

async function publishResults() {
  const button = el("publishResults");

  try {
    requireAdmin();

    if (votingClosed) {
      throw new Error(
        "Voting is closed. Use the final results process."
      );
    }

    if (!confirm(
      "Publish today's official leadership results?"
    )) {
      return;
    }

    if (button) {
      button.disabled = true;
      button.textContent = "PUBLISHING...";
    }

    message("adminMessage", "Calculating and publishing results...");

    const result = await calculateRankings();

    await set(
      ref(db, `leadershipDailyResults/${today}`),
      result
    );

    displayRankings(result.rankings);

    message(
      "adminMessage",
      "Official leadership results published successfully."
    );

  } catch (error) {
    console.error("Publish results error:", error);

    message(
      "adminMessage",
      "Publishing failed: " + error.message
    );

  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = "PUBLISH OFFICIAL RESULTS";
    }
  }
}


/* =====================================================
   13. CLOSE VOTING AND RECONCILE
   ===================================================== */

async function closeVoting() {
  const button = el("closeVoting");

  try {
    requireAdmin();

    if (!confirm(
      votingClosed
        ? "Retry reconciliation and publish the final results?"
        : "WARNING: Close today's voting permanently and publish final results?"
    )) {
      return;
    }

    if (button) {
      button.disabled = true;
      button.textContent = "PROCESSING...";
    }

    message("adminMessage", "Closing voting and reconciling votes...");

    if (!votingClosed) {
      await set(
        ref(db, `leadershipDailySettings/${today}/closed`),
        true
      );

      votingClosed = true;
    }

    message(
      "votingStatus",
      "🔴 VOTING IS CLOSED"
    );

    /*
       Rebuild totals using the Worker.
       The Worker must verify the admin token.
    */

    await workerRequest(
      "/reconcile",
      {
        method: "POST",
        body: {
          date: today
        }
      }
    );

    /*
       Fetch the reconciled totals and calculate
       the final official rankings.
    */

    const result = await calculateRankings();

    result.closed = true;
    result.updatedAt = Date.now();

    await set(
      ref(db, `leadershipDailyResults/${today}`),
      result
    );

    displayRankings(result.rankings);

    message(
      "adminMessage",
      "Voting is closed. Final totals reconciled and official results published."
    );

    alert(
      "Voting has been closed and final results published successfully."
    );

  } catch (error) {
    console.error("Close voting error:", error);

    message(
      "adminMessage",
      "Final processing needs attention: " + error.message
    );

    alert(
      "The process needs attention: " + error.message
    );

  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = votingClosed
        ? "RETRY FINAL RESULTS"
        : "CLOSE VOTING & PUBLISH FINAL RESULTS";
    }
  }
}


/* =====================================================
   14. REFRESH ADMIN TOTALS
   ===================================================== */

async function refreshAdminVotes() {
  await viewVotes();
}


/* =====================================================
   15. BUTTON EVENTS
   ===================================================== */

el("viewVotes")?.addEventListener(
  "click",
  viewVotes
);

el("publishResults")?.addEventListener(
  "click",
  publishResults
);

el("closeVoting")?.addEventListener(
  "click",
  closeVoting
);


/* =====================================================
   16. ADMIN AUTHENTICATION
   Existing admin UID and login are preserved.
   ===================================================== */

onAuthStateChanged(auth, user => {
  currentUser = user || null;

  const controls = el("adminControls");

  if (!user) {
    if (controls) {
      controls.style.display = "none";
    }

    if (statusUnsubscribe) {
      statusUnsubscribe();
      statusUnsubscribe = null;
    }

    message(
      "adminStatus",
      "No community account is signed in. Sign in to your Kulzzy community account first."
    );

    message(
      "adminMessage",
      "Administrator authentication is required."
    );

    return;
  }

  if (user.uid !== ADMIN_UID) {
    if (controls) {
      controls.style.display = "none";
    }

    message(
      "adminStatus",
      "ACCESS DENIED. This account is not authorised."
    );

    message(
      "adminMessage",
      "Only the authorised administrator can manage this challenge."
    );

    return;
  }

  if (controls) {
    controls.style.display = "block";
  }

  message(
    "adminStatus",
    "Administrator access verified."
  );

  message(
    "adminMessage",
    "Administrator authenticated. Connecting to secure voting service..."
  );

  listenToVotingStatus();
});


/* =====================================================
   17. DAILY DATE ROLLOVER
   ===================================================== */

setInterval(() => {
  const newDate = getNigeriaDate();

  if (newDate === today) return;

  today = newDate;

  latestRankings = [];
  latestTotals = {};
  votingClosed = false;

  document.getElementById("adminDate").textContent =
    "World date: " + today;

  if (currentUser?.uid === ADMIN_UID) {
    listenToVotingStatus();

    message(
      "adminResults",
      "New day's vote totals have not been loaded yet."
    );

    message(
      "adminMessage",
      "New challenge day detected. Ready to load today's totals."
    );
  }

}, 30000);
