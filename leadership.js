/* =========================================================
   KULZZY UNIVERSAL LEADERSHIP CHALLENGE
   SECURE COMPLETE LEADERSHIP SYSTEM
   VERSION 5.1

   Uses the App Check instance initialized by index.html.
   Voting records and totals are accessed through Cloudflare.
   Existing Firebase authentication and admin UID preserved.
   ========================================================= */

import { getApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";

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

import {
  getToken
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app-check.js";


/* =========================================================
   1. FIREBASE CONNECTION
   ========================================================= */

const app = getApp();
const db = getDatabase(app);
const auth = getAuth(app);


/* =========================================================
   2. CONFIGURATION
   ========================================================= */

const ADMIN_UID = "J5bniEYbkIaDLmn4RPBbAC7crf23";

const WORKER_URL =
  "https://kulzzy-leadership-votes.donshangti2.workers.dev";

const PATHS = {
  profiles: "profiles",
  entries: "leadershipDailyEntries",
  settings: "leadershipDailySettings",
  results: "leadershipDailyResults"
};


/* =========================================================
   3. REUSE EXISTING COMMUNITY APP CHECK
   App Check is initialized once in index.html.
   ========================================================= */

const appCheck = window.kulzzyAppCheck;

if (!appCheck) {
  throw new Error(
    "Kulzzy App Check is unavailable. Check the App Check initialization in index.html."
  );
}


/* =========================================================
   4. APPLICATION STATE
   ========================================================= */

let currentUser = null;
let currentDate = getNigeriaDate();

let contestants = {};
let voteCounts = {};

let publishedResults = null;
let myVote = null;

let votingClosed = false;

let dailyUnsubscribers = [];

let lastAuthUid = null;

let totalsRefreshTimer = null;
let totalsRequestRunning = false;
let voteStatusRequestRunning = false;
let rolloverTimer = null;


/* =========================================================
   5. HTML HELPERS
   ========================================================= */

function element(id) {
  return document.getElementById(id);
}

function showMessage(id, message) {
  const el = element(id);

  if (el) {
    el.textContent = message;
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


/* =========================================================
   6. NIGERIA DATE
   ========================================================= */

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

function dailyPath(path) {
  return `${path}/${currentDate}`;
}


/* =========================================================
   7. STATUS DISPLAY
   ========================================================= */

function updateDateStatus() {
  const date = currentDate.split("-").reverse().join("/");

  showMessage(
    "klcDateStatus",
    `World date: ${date} | ${votingClosed ? "Voting closed" : "Voting open"}`
  );
}


/* =========================================================
   8. SECURE WORKER REQUEST
   ========================================================= */

async function workerRequest(route, options = {}) {
  if (!currentUser) {
    throw new Error("Please sign in first.");
  }

  if (!appCheck) {
    throw new Error("App verification is unavailable.");
  }

  const idToken = await currentUser.getIdToken();

  const appCheckResult = await getToken(appCheck);

  if (!appCheckResult || !appCheckResult.token) {
    throw new Error(
      "App verification could not be completed. Please refresh and try again."
    );
  }

  const headers = {
    "Authorization": `Bearer ${idToken}`,
    "X-Firebase-AppCheck": appCheckResult.token,
    "Content-Type": "application/json"
  };

  const response = await fetch(
    `${WORKER_URL}${route}`,
    {
      method: options.method || "GET",
      headers,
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
      "The voting server returned an invalid response."
    );
  }

  if (!response.ok) {
    throw new Error(
      result.error || `Voting server request failed (${response.status}).`
    );
  }

  return result;
}


/* =========================================================
   9. LOAD COMMUNITY PROFILE
   ========================================================= */

async function getMyProfile() {
  if (!currentUser) {
    throw new Error("Please sign in to your community account.");
  }

  const snapshot = await get(
    ref(db, `${PATHS.profiles}/${currentUser.uid}`)
  );

  if (!snapshot.exists()) {
    throw new Error("Your community profile could not be found.");
  }

  const profile = snapshot.val();

  if (!profile.name || typeof profile.name !== "string") {
    throw new Error("Your community profile has no valid name.");
  }

  const username =
    typeof profile.username === "string"
      ? profile.username
      : "";

  const photo =
    typeof profile.photo === "string"
      ? profile.photo
      : "";

  return {
    uid: currentUser.uid,
    name: profile.name,
    username,
    photo,
    searchName: profile.name.trim().toLowerCase(),
    searchUsername: (
      username || profile.name
    ).trim().toLowerCase()
  };
}


/* =========================================================
   10. REGISTER AS A CONTESTANT
   ========================================================= */

async function joinChallenge() {
  if (!currentUser) {
    showMessage(
      "klcMyStatus",
      "Please sign in to your community account first."
    );
    return;
  }

  if (votingClosed) {
    showMessage(
      "klcMyStatus",
      "Today's leadership voting has closed."
    );
    return;
  }

  const button = element("klcJoinBtn");

  if (button) {
    button.disabled = true;
    button.textContent = "REGISTERING...";
  }

  try {
    const profile = await getMyProfile();

    const entryRef = ref(
      db,
      `${PATHS.entries}/${currentDate}/${currentUser.uid}`
    );

    const existing = await get(entryRef);

    if (existing.exists()) {
      showMessage(
        "klcMyStatus",
        "You are already registered as a contestant today."
      );
      return;
    }

    await set(entryRef, {
      uid: profile.uid,
      name: profile.name,
      username: profile.username,
      photo: profile.photo,
      searchName: profile.searchName,
      searchUsername: profile.searchUsername,
      joinedAt: Date.now()
    });

    showMessage(
      "klcMyStatus",
      "Congratulations! You have successfully entered today's leadership challenge."
    );

  } catch (error) {
    console.error("Leadership registration error:", error);

    showMessage(
      "klcMyStatus",
      `Registration failed: ${error.message}`
    );

  } finally {
    if (button) {
      renderMyStatus();
    }
  }
}


/* =========================================================
   11. LISTENER CLEANUP
   ========================================================= */

function stopDailyListeners() {
  dailyUnsubscribers.forEach(unsubscribe => {
    try {
      unsubscribe();
    } catch (error) {
      console.warn("Listener cleanup:", error);
    }
  });

  dailyUnsubscribers = [];

  if (totalsRefreshTimer) {
    clearInterval(totalsRefreshTimer);
    totalsRefreshTimer = null;
  }

  totalsRequestRunning = false;
  voteStatusRequestRunning = false;
}

function addDailyListener(unsubscribe) {
  if (typeof unsubscribe === "function") {
    dailyUnsubscribers.push(unsubscribe);
  }
}


/* =========================================================
   12. LOAD PRIVATE VOTE STATUS
   Uses Cloudflare Worker. No direct vote-path read.
   ========================================================= */

async function refreshMyVote() {
  if (!currentUser || voteStatusRequestRunning) return;

  voteStatusRequestRunning = true;

  try {
    const result = await workerRequest(
      `/my-vote?date=${encodeURIComponent(currentDate)}`
    );

    myVote = result.hasVoted
      ? {
          candidateUid: result.candidateUid
        }
      : null;

    renderContestants();
    renderMyStatus();

  } catch (error) {
    console.error("Private vote status error:", error);

    showMessage(
      "klcMyStatus",
      "Unable to verify your voting status. Please refresh."
    );

  } finally {
    voteStatusRequestRunning = false;
  }
}


/* =========================================================
   13. LOAD PROTECTED VOTE TOTALS
   Uses Cloudflare Worker. No direct vote-path read.
   ========================================================= */

async function refreshVoteTotals() {
  if (!currentUser || totalsRequestRunning) {
    return;
  }

  totalsRequestRunning = true;

  try {
    const result = await workerRequest(
      `/totals?date=${encodeURIComponent(currentDate)}`
    );

    if (result.success) {
      voteCounts = result.totals || {};
      renderContestants();
    }

  } catch (error) {
    console.error("Vote totals error:", error);

  } finally {
    totalsRequestRunning = false;
  }
}


/* =========================================================
   14. START DAILY LISTENERS
   ========================================================= */

function startDailyListeners() {
  stopDailyListeners();

  contestants = {};
  voteCounts = {};
  publishedResults = null;
  myVote = null;
  votingClosed = false;

  renderContestants();
  renderMyStatus();
  updateDateStatus();


  /* 14a. Contestants */

  addDailyListener(
    onValue(
      ref(db, dailyPath(PATHS.entries)),
      snapshot => {
        contestants = snapshot.val() || {};

        renderContestants();
        renderMyStatus();
      },
      error => {
        console.error("Contestant loading error:", error);

        showMessage(
          "klcContestants",
          `Unable to load contestants: ${error.message}`
        );
      }
    )
  );


  /* 14b. Voting status */

  addDailyListener(
    onValue(
      ref(db, `${dailyPath(PATHS.settings)}/closed`),
      snapshot => {
        votingClosed = snapshot.val() === true;

        updateDateStatus();
        renderContestants();
        renderMyStatus();
      },
      error => {
        console.error("Voting settings error:", error);

        showMessage(
          "klcDateStatus",
          `Unable to load voting status: ${error.message}`
        );
      }
    )
  );


  /* 14c. Published results */

  addDailyListener(
    onValue(
      ref(db, dailyPath(PATHS.results)),
      snapshot => {
        publishedResults = snapshot.val() || null;

        renderResults();
        renderTopThree();
      },
      error => {
        console.error("Results loading error:", error);

        showMessage(
          "klcResults",
          `Unable to load results: ${error.message}`
        );
      }
    )
  );


  /* 14d. Initial protected totals and vote status */

  refreshVoteTotals();
  refreshMyVote();


  /* 14e. Refresh live totals every 10 seconds */

  totalsRefreshTimer = setInterval(() => {
    if (getNigeriaDate() !== currentDate) return;

    refreshVoteTotals();
  }, 10000);
}


/* =========================================================
   15. MY STATUS
   ========================================================= */

function renderMyStatus() {
  if (!currentUser) {
    showMessage(
      "klcMyStatus",
      "Sign in to enter the leadership challenge and vote."
    );

    return;
  }

  const myEntry = contestants[currentUser.uid];

  if (myEntry) {
    showMessage(
      "klcMyStatus",
      "You are registered as a contestant today."
    );

  } else if (votingClosed) {
    showMessage(
      "klcMyStatus",
      "Today's leadership challenge is closed."
    );

  } else {
    showMessage(
      "klcMyStatus",
      "You have not entered today's leadership challenge."
    );
  }

  if (myVote) {
    showMessage(
      "klcMyStatus",
      "Your vote has been recorded. Thank you for participating."
    );
  }

  const button = element("klcJoinBtn");

  if (button) {
    button.disabled =
      Boolean(myEntry) || votingClosed || !currentUser;

    button.textContent = myEntry
      ? "YOU ARE REGISTERED"
      : votingClosed
        ? "VOTING CLOSED"
        : "CONTEST FOR LEADERSHIP";
  }
}


/* =========================================================
   16. CONTESTANT SEARCH
   ========================================================= */

function getFilteredContestants() {
  const search = (
    element("klcSearch")?.value || ""
  ).trim().toLowerCase();

  return Object.values(contestants).filter(person => {
    const name = String(
      person.name || ""
    ).toLowerCase();

    const username = String(
      person.username || ""
    ).toLowerCase();

    return (
      !search ||
      name.startsWith(search) ||
      username.startsWith(search)
    );
  });
}


/* =========================================================
   17. DISPLAY CONTESTANTS
   ========================================================= */

function renderContestants() {
  const container = element("klcContestants");

  if (!container) return;

  const people = getFilteredContestants();

  if (!people.length) {
    container.textContent =
      Object.keys(contestants).length
        ? "No contestant matches your search."
        : "No contestants have registered today.";

    return;
  }

  people.sort((a, b) =>
    String(a.name || "").localeCompare(
      String(b.name || "")
    )
  );

  container.innerHTML = people.map(person => {
    const uid = escapeHTML(person.uid);
    const name = escapeHTML(person.name);
    const username = escapeHTML(person.username || "");
    const photo = escapeHTML(person.photo || "");

    const isMe =
      currentUser &&
      person.uid === currentUser.uid;

    const buttonDisabled =
      !currentUser ||
      isMe ||
      Boolean(myVote) ||
      votingClosed;

    let buttonText = "VOTE";

    if (isMe) buttonText = "YOUR PROFILE";
    else if (myVote) buttonText = "VOTE USED";
    else if (votingClosed) buttonText = "CLOSED";

    const totalVotes =
      Number(voteCounts[person.uid] || 0);

    const avatar = photo
      ? `<img src="${photo}" alt="${name}" style="width:65px;height:65px;border-radius:50%;object-fit:cover;">`
      : `<div style="width:65px;height:65px;border-radius:50%;background:#172a4a;display:flex;align-items:center;justify-content:center;font-size:25px;">👤</div>`;

    return `
      <div style="display:flex;align-items:center;gap:12px;background:#0b1b38;border:1px solid #314365;border-radius:12px;padding:12px;margin:9px 0;color:white;">

        ${avatar}

        <div style="flex:1;min-width:0;">
          <div style="font-weight:bold;">${name}</div>

          <div style="font-size:12px;color:#c4cce0;">
            ${username}
          </div>

          <div style="font-size:13px;color:#ffd700;margin-top:5px;">
            🗳️ ${totalVotes} votes
          </div>
        </div>

        <button
          type="button"
          data-vote-uid="${uid}"
          ${buttonDisabled ? "disabled" : ""}
          style="background:${buttonDisabled ? "#555" : "#ffd700"};color:${buttonDisabled ? "white" : "#06122a"};border:0;border-radius:8px;padding:10px 13px;font-weight:bold;"
        >
          ${buttonText}
        </button>

      </div>
    `;
  }).join("");
}


/* =========================================================
   18. SECURE VOTING
   ========================================================= */

async function castVote(candidateUid) {
  if (!currentUser) {
    alert("Please sign in before voting.");
    return;
  }

  if (votingClosed) {
    alert("Voting has closed.");
    return;
  }

  if (candidateUid === currentUser.uid) {
    alert("You cannot vote for yourself.");
    return;
  }

  if (!contestants[candidateUid]) {
    alert("This contestant is not registered today.");
    return;
  }

  if (myVote) {
    alert("You have already used your vote today.");
    return;
  }

  const buttons = document.querySelectorAll(
    `[data-vote-uid="${CSS.escape(candidateUid)}"]`
  );

  buttons.forEach(button => {
    button.disabled = true;
    button.textContent = "SUBMITTING...";
  });

  try {
    const result = await workerRequest(
      "/vote",
      {
        method: "POST",
        body: {
          candidateUid
        }
      }
    );

    if (!result.success) {
      throw new Error(
        result.error || "Vote submission failed."
      );
    }

    myVote = {
      candidateUid
    };

    if (!result.totalsPending) {
      voteCounts[candidateUid] =
        Number(result.total || 0);
    }

    renderContestants();
    renderMyStatus();

    if (result.totalsPending) {
      alert(
        "Your vote has been safely recorded. Vote totals will be reconciled."
      );
    } else {
      alert(
        "Your vote has been submitted successfully. Thank you for participating!"
      );
    }

    refreshVoteTotals();

  } catch (error) {
    console.error("Voting error:", error);

    alert(
      error.message || "Your vote could not be submitted."
    );

    await refreshMyVote();
    renderContestants();
  }
}


/* =========================================================
   19. LEADERSHIP TITLES
   ========================================================= */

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


/* =========================================================
   20. TOP THREE
   ========================================================= */

function renderTopThree() {
  const container = element("klcTopThree");

  if (!container) return;

  if (
    !publishedResults ||
    !publishedResults.rankings
  ) {
    container.textContent =
      "Official leaders will appear here after results are published.";

    return;
  }

  const top = Object.values(
    publishedResults.rankings
  )
    .filter(person => person.rank <= 3)
    .sort((a, b) => a.rank - b.rank);

  if (!top.length) {
    container.textContent =
      "No official leaders have been published.";

    return;
  }

  container.innerHTML = `
    <div style="display:flex;gap:12px;overflow-x:auto;padding:8px 0;">

      ${top.map(person => `
        <div style="min-width:220px;background:#0b1b38;border:1px solid #ffd700;border-radius:14px;padding:15px;color:white;text-align:center;">

          <div style="font-size:28px;">
            ${person.rank === 1 ? "🥇" : person.rank === 2 ? "🥈" : "🥉"}
          </div>

          <div style="font-weight:bold;">
            ${escapeHTML(person.name)}
          </div>

          <div style="color:#ffd700;font-size:13px;margin-top:6px;">
            ${escapeHTML(getLeadershipTitle(person.rank))}
          </div>

          <div style="margin-top:8px;font-size:12px;">
            ${Number(person.votes || 0)} votes
          </div>

        </div>
      `).join("")}

    </div>
  `;
}


/* =========================================================
   21. OFFICIAL RESULTS
   ========================================================= */

function renderResults() {
  const container = element("klcResults");

  if (!container) return;

  if (
    !publishedResults ||
    !publishedResults.rankings
  ) {
    container.textContent =
      "Today's official results have not been published.";

    return;
  }

  const rankings = Object.values(
    publishedResults.rankings
  ).sort((a, b) => a.rank - b.rank);

  container.innerHTML = `
    <div style="color:#ffd700;font-weight:bold;margin-bottom:12px;">
      OFFICIAL LEADERSHIP RESULTS
    </div>

    ${rankings.map(person => `
      <div style="background:#0b1b38;border:1px solid #314365;border-radius:9px;padding:11px;margin:7px 0;color:white;">

        <strong>#${person.rank}</strong>
        &nbsp;
        ${escapeHTML(person.name)}

        <div style="font-size:12px;color:#ffd700;margin-top:4px;">
          ${escapeHTML(getLeadershipTitle(person.rank))}
        </div>

        <div style="font-size:12px;color:#c4cce0;">
          ${Number(person.votes || 0)} votes
        </div>

      </div>
    `).join("")}
  `;
}


/* =========================================================
   22. ADMIN ACCESS
   ========================================================= */

function configureAdmin() {
  const panel = element("klcAdminPanel");

  if (panel) {
    panel.style.display =
      currentUser &&
      currentUser.uid === ADMIN_UID
        ? "block"
        : "none";
  }
}


/* =========================================================
   23. ADMIN RANKING CALCULATION
   Uses protected Worker totals.
   Does not read individual vote records.
   ========================================================= */

async function calculateRankings() {
  if (
    !currentUser ||
    currentUser.uid !== ADMIN_UID
  ) {
    throw new Error("Administrator access required.");
  }

  const entriesSnapshot = await get(
    ref(db, dailyPath(PATHS.entries))
  );

  const entries = entriesSnapshot.val() || {};

  const totalsResult = await workerRequest(
    `/totals?date=${encodeURIComponent(currentDate)}`
  );

  const totals = totalsResult.totals || {};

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
    .map((person, index) => ({
      ...person,
      rank: index + 1,
      title: getLeadershipTitle(index + 1)
    }));

  return {
    date: currentDate,
    closed: votingClosed,
    updatedAt: Date.now(),
    totalContestants: rankings.length,
    rankings
  };
}


/* =========================================================
   24. ADMIN PREVIEW
   ========================================================= */

async function previewAdminRankings() {
  const preview = element("klcAdminPreview");

  if (preview) {
    preview.textContent = "Calculating rankings...";
  }

  try {
    await refreshVoteTotals();

    const result = await calculateRankings();

    if (preview) {
      preview.innerHTML = result.rankings.map(person => `
        <div style="padding:7px;border-bottom:1px solid #314365;">

          #${person.rank}
          —
          ${escapeHTML(person.name)}
          —
          ${person.votes} votes

          <div style="color:#ffd700;font-size:12px;">
            ${escapeHTML(person.title)}
          </div>

        </div>
      `).join("") || "No contestants yet.";
    }

  } catch (error) {
    console.error(error);

    if (preview) {
      preview.textContent = error.message;
    }
  }
}


/* =========================================================
   25. ADMIN PUBLISH RESULTS
   ========================================================= */

async function publishResults() {
  if (
    !currentUser ||
    currentUser.uid !== ADMIN_UID
  ) {
    alert("Administrator access required.");
    return;
  }

  if (votingClosed) {
    alert(
      "Voting is closed. Use the final results from the closing process."
    );
    return;
  }

  if (!confirm(
    "Publish today's current leadership rankings?"
  )) {
    return;
  }

  try {
    const result = await calculateRankings();

    await set(
      ref(db, dailyPath(PATHS.results)),
      result
    );

    alert(
      "Leadership rankings published successfully."
    );

  } catch (error) {
    console.error("Publish results error:", error);

    alert(
      `Could not publish results: ${error.message}`
    );
  }
}


/* =========================================================
   26. ADMIN CLOSE AND RECONCILE
   Retry remains possible if reconciliation fails.
   ========================================================= */

async function closeVoting() {
  if (
    !currentUser ||
    currentUser.uid !== ADMIN_UID
  ) {
    alert("Administrator access required.");
    return;
  }

  if (!confirm(
    "Close today's voting permanently and publish the final results?"
  )) {
    return;
  }

  const closeButton = element("klcCloseVoting");

  if (closeButton) {
    closeButton.disabled = true;
    closeButton.textContent = "CLOSING...";
  }

  try {
    // Close the voting gate in Firebase if not already closed.

    if (!votingClosed) {
      await set(
        ref(db, `${dailyPath(PATHS.settings)}/closed`),
        true
      );

      votingClosed = true;

      updateDateStatus();
      renderContestants();
      renderMyStatus();
    }

    // Rebuild totals from the actual saved vote records.

    await workerRequest(
      "/reconcile",
      {
        method: "POST",
        body: {
          date: currentDate
        }
      }
    );

    // Load the reconciled totals.

    await refreshVoteTotals();

    // Calculate final rankings.

    const result = await calculateRankings();

    result.closed = true;
    result.updatedAt = Date.now();

    // Publish final official results.

    await set(
      ref(db, dailyPath(PATHS.results)),
      result
    );

    alert(
      "Voting has been closed. Final vote totals have been reconciled and official results published."
    );

  } catch (error) {
    console.error("Close voting error:", error);

    alert(
      `Voting may already be closed. Reconciliation or publishing needs attention: ${error.message}. You can retry this process.`
    );

  } finally {
    if (closeButton) {
      closeButton.disabled = false;

      closeButton.textContent =
        votingClosed
          ? "RETRY FINAL RESULTS"
          : "CLOSE VOTING";
    }
  }
}


/* =========================================================
   27. ADMIN REFRESH
   ========================================================= */

async function refreshAdminVotes() {
  await refreshVoteTotals();
  await previewAdminRankings();
}


/* =========================================================
   28. BUTTON EVENTS
   ========================================================= */

element("klcJoinBtn")?.addEventListener(
  "click",
  joinChallenge
);

element("klcSearch")?.addEventListener(
  "input",
  renderContestants
);

element("klcContestants")?.addEventListener(
  "click",
  event => {
    const button = event.target.closest(
      "[data-vote-uid]"
    );

    if (!button) return;

    const uid = button.getAttribute("data-vote-uid");

    if (uid) {
      castVote(uid);
    }
  }
);

element("klcRefreshVotes")?.addEventListener(
  "click",
  refreshAdminVotes
);

element("klcPublishResults")?.addEventListener(
  "click",
  publishResults
);

element("klcCloseVoting")?.addEventListener(
  "click",
  closeVoting
);


/* =========================================================
   29. AUTOMATIC NIGERIA-DAY ROLLOVER
   ========================================================= */

rolloverTimer = setInterval(() => {
  const nigeriaToday = getNigeriaDate();

  if (nigeriaToday === currentDate) {
    return;
  }

  currentDate = nigeriaToday;

  if (currentUser) {
    startDailyListeners();
    configureAdmin();

  } else {
    contestants = {};
    voteCounts = {};
    publishedResults = null;
    myVote = null;
    votingClosed = false;

    renderContestants();
    renderResults();
    renderTopThree();
    renderMyStatus();

    updateDateStatus();
  }

}, 30000);


/* =========================================================
   30. FIREBASE AUTHENTICATION
   Existing login remains unchanged.
   ========================================================= */

onAuthStateChanged(auth, user => {
  currentUser = user || null;

  const nextUid = currentUser?.uid || null;

  configureAdmin();

  if (nextUid !== lastAuthUid) {
    lastAuthUid = nextUid;

    if (currentUser) {
      startDailyListeners();

      showMessage(
        "klcDateStatus",
        "Your community account is connected. Loading the leadership challenge..."
      );

    } else {
      stopDailyListeners();

      contestants = {};
      voteCounts = {};
      publishedResults = null;
      myVote = null;
      votingClosed = false;

      showMessage(
        "klcDateStatus",
        "Please sign in to your community account to access the challenge."
      );

      showMessage(
        "klcContestants",
        "Sign in to load today's contestants."
      );

      showMessage(
        "klcResults",
        "Sign in to load today's official results."
      );

      showMessage(
        "klcTopThree",
        "Sign in to load today's official leaders."
      );

      showMessage(
        "klcMyStatus",
        "Sign in to enter the leadership challenge and vote."
      );
    }
  }

  renderContestants();
  renderMyStatus();
});


/* =========================================================
   31. INITIAL DISPLAY
   ========================================================= */

updateDateStatus();

showMessage(
  "klcContestants",
  "Waiting for your community account to connect..."
);

showMessage(
  "klcResults",
  "Loading official results..."
);

showMessage(
  "klcTopThree",
  "Loading today's official leaders..."
);
