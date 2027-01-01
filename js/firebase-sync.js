import { initializeApp, getApps, getApp } from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js';
import {
  getFirestore,
  collection,
  doc,
  getDocFromServer,
  getDocs,
  onSnapshot,
  query,
  limit,
  setDoc,
  writeBatch,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js';

const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

const CATALOG_VERSION = 2;
const CATALOG_SECTIONS = ['meta', 'courses', 'places', 'running', 'sketch'];
const unsubscribers = [];

function handleFirestoreError(error, operationType, path) {
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: null,
      email: null,
      emailVerified: null,
      isAnonymous: null,
      tenantId: null,
      providerInfo: [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  return new Error(JSON.stringify(errInfo));
}

function buildSectionPayloads(localData) {
  const d = localData || {};
  return {
    meta: {
      section: 'meta',
      version: CATALOG_VERSION,
      CATS: d.CATS || {},
      CHIPS: d.CHIPS || {},
      REGIONS: d.REGIONS || {},
      SREGIONS: d.SREGIONS || {},
      WINTER: Array.isArray(d.WINTER) ? d.WINTER : [],
      SOURCES: d.SOURCES || {},
      REMOVED_COUNT: typeof d.REMOVED_COUNT === 'number' ? d.REMOVED_COUNT : 0,
    },
    courses: {
      section: 'courses',
      version: CATALOG_VERSION,
      COURSES: Array.isArray(d.COURSES) ? d.COURSES : [],
      COURSE_PATHS: d.COURSE_PATHS || {},
    },
    places: {
      section: 'places',
      version: CATALOG_VERSION,
      PLACES: Array.isArray(d.PLACES) ? d.PLACES : [],
    },
    running: {
      section: 'running',
      version: CATALOG_VERSION,
      RUN_ROUTES: Array.isArray(d.RUN_ROUTES) ? d.RUN_ROUTES : [],
      RUN_SPOTS: Array.isArray(d.RUN_SPOTS) ? d.RUN_SPOTS : [],
    },
    sketch: {
      section: 'sketch',
      version: CATALOG_VERSION,
      SKETCH_RUNS: Array.isArray(d.SKETCH_RUNS) ? d.SKETCH_RUNS : [],
    },
  };
}

function mergeSectionsToLocalData(sectionsMap, fallbackData) {
  const fb = fallbackData || {};
  const meta = sectionsMap.meta || {};
  const courses = sectionsMap.courses || {};
  const places = sectionsMap.places || {};
  const running = sectionsMap.running || {};
  const sketch = sectionsMap.sketch || {};

  return {
    CATS: meta.CATS && Object.keys(meta.CATS).length ? meta.CATS : (fb.CATS || {}),
    CHIPS: meta.CHIPS && Object.keys(meta.CHIPS).length ? meta.CHIPS : (fb.CHIPS || {}),
    REGIONS: meta.REGIONS && Object.keys(meta.REGIONS).length ? meta.REGIONS : (fb.REGIONS || {}),
    SREGIONS: meta.SREGIONS && Object.keys(meta.SREGIONS).length ? meta.SREGIONS : (fb.SREGIONS || {}),
    WINTER: Array.isArray(meta.WINTER) && meta.WINTER.length ? meta.WINTER : (fb.WINTER || []),
    SOURCES: meta.SOURCES && Object.keys(meta.SOURCES).length ? meta.SOURCES : (fb.SOURCES || {}),
    REMOVED_COUNT: typeof meta.REMOVED_COUNT === 'number' ? meta.REMOVED_COUNT : (fb.REMOVED_COUNT || 0),
    COURSES: Array.isArray(courses.COURSES) && courses.COURSES.length ? courses.COURSES : (fb.COURSES || []),
    COURSE_PATHS: courses.COURSE_PATHS && Object.keys(courses.COURSE_PATHS).length ? courses.COURSE_PATHS : (fb.COURSE_PATHS || {}),
    PLACES: Array.isArray(places.PLACES) && places.PLACES.length ? places.PLACES : (fb.PLACES || []),
    RUN_ROUTES: Array.isArray(running.RUN_ROUTES) && running.RUN_ROUTES.length ? running.RUN_ROUTES : (fb.RUN_ROUTES || []),
    RUN_SPOTS: Array.isArray(running.RUN_SPOTS) && running.RUN_SPOTS.length ? running.RUN_SPOTS : (fb.RUN_SPOTS || []),
    SKETCH_RUNS: Array.isArray(sketch.SKETCH_RUNS) && sketch.SKETCH_RUNS.length ? sketch.SKETCH_RUNS : (fb.SKETCH_RUNS || []),
  };
}

function sanitizeMarks(rawMarks) {
  const clean = {};
  if (!rawMarks || typeof rawMarks !== 'object') return clean;
  for (const [id, value] of Object.entries(rawMarks)) {
    if (typeof id !== 'string' || !id || id.length > 128) continue;
    if (!value || typeof value !== 'object') continue;
    const wish = Boolean(value.wish);
    const done = Boolean(value.done);
    if (!wish && !done) continue;
    const entry = {};
    if (wish) entry.wish = true;
    if (done) entry.done = true;
    clean[id] = entry;
  }
  return clean;
}

function sanitizeTheme(theme) {
  return theme === 'night' ? 'night' : 'paper';
}

async function initFirebase() {
  const res = await fetch('./firebase-applet-config.json', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Failed to load firebase-applet-config.json (HTTP ${res.status})`);
  }
  const cfg = await res.json();
  if (!cfg.firestoreDatabaseId) {
    throw new Error('Missing firestoreDatabaseId in firebase-applet-config.json');
  }
  const app = getApps().length ? getApp() : initializeApp(cfg);
  const db = getFirestore(app, cfg.firestoreDatabaseId);
  return { db, config: cfg };
}

async function testConnection(db) {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

function cleanupListeners() {
  while (unsubscribers.length) {
    const unsub = unsubscribers.pop();
    try {
      unsub();
    } catch {
      // Ignore unsubscribe errors on teardown
    }
  }
}

window.addEventListener('pagehide', cleanupListeners);

(async () => {
  try {
    const { db, config } = await initFirebase();
    testConnection(db);

    const api = {
      ready: true,
      projectId: config.projectId,
      databaseId: config.firestoreDatabaseId,
      OperationType,
      handleFirestoreError,

      async loadOrSeedCatalog(fallbackData) {
        const catalogPath = 'catalog';
        const sectionsMap = {};
        let seededCount = 0;
        let fromFirestore = false;

        try {
          const snap = await getDocs(query(collection(db, catalogPath), limit(10)));
          snap.forEach((docSnap) => {
            if (CATALOG_SECTIONS.includes(docSnap.id)) {
              sectionsMap[docSnap.id] = docSnap.data();
            }
          });
          fromFirestore = Object.keys(sectionsMap).length > 0;
        } catch (error) {
          handleFirestoreError(error, OperationType.LIST, catalogPath);
          return { data: fallbackData, source: 'fallback', seededCount: 0 };
        }

        const outdated = CATALOG_SECTIONS.filter((sec) => {
          const docData = sectionsMap[sec];
          if (!docData) return true;
          const ver = Number(docData.version) || 0;
          return ver < CATALOG_VERSION;
        });
        if (outdated.length > 0 && fallbackData && typeof fallbackData === 'object') {
          const payloads = buildSectionPayloads(fallbackData);
          try {
            const batch = writeBatch(db);
            for (const sec of outdated) {
              const docRef = doc(db, catalogPath, sec);
              batch.set(docRef, { ...payloads[sec], updatedAt: serverTimestamp() });
              sectionsMap[sec] = payloads[sec];
              seededCount += 1;
            }
            await batch.commit();
            fromFirestore = true;
          } catch (error) {
            handleFirestoreError(error, OperationType.WRITE, catalogPath);
          }
        }

        return {
          data: mergeSectionsToLocalData(sectionsMap, fallbackData),
          source: fromFirestore ? (seededCount > 0 ? 'seeded' : 'firestore') : 'fallback',
          seededCount,
        };
      },

      subscribeMarks({ onRemote, onMissing } = {}) {
        const path = 'userState/marks';
        const ref = doc(db, 'userState', 'marks');
        const unsub = onSnapshot(
          ref,
          (snap) => {
            if (snap.metadata && snap.metadata.hasPendingWrites) return;
            if (snap.exists()) {
              const data = snap.data() || {};
              if (typeof onRemote === 'function') {
                onRemote(sanitizeMarks(data.marks), { fromCache: snap.metadata.fromCache });
              }
            } else if (!snap.metadata.fromCache && typeof onMissing === 'function') {
              onMissing();
            }
          },
          (error) => {
            handleFirestoreError(error, OperationType.GET, path);
          }
        );
        unsubscribers.push(unsub);
        return unsub;
      },

      async saveMarks(rawMarks) {
        const path = 'userState/marks';
        const clean = sanitizeMarks(rawMarks);
        try {
          await setDoc(doc(db, 'userState', 'marks'), {
            marks: clean,
            migratedLegacy: true,
            updatedAt: serverTimestamp(),
          });
          return true;
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, path);
          return false;
        }
      },

      subscribePrefs({ onRemote, onMissing } = {}) {
        const path = 'userState/prefs';
        const ref = doc(db, 'userState', 'prefs');
        const unsub = onSnapshot(
          ref,
          (snap) => {
            if (snap.exists()) {
              const data = snap.data() || {};
              if (typeof onRemote === 'function') {
                onRemote(sanitizeTheme(data.theme), { fromCache: snap.metadata.fromCache });
              }
            } else if (!snap.metadata.fromCache && typeof onMissing === 'function') {
              onMissing();
            }
          },
          (error) => {
            handleFirestoreError(error, OperationType.GET, path);
          }
        );
        unsubscribers.push(unsub);
        return unsub;
      },

      async savePrefs(theme) {
        const path = 'userState/prefs';
        const cleanTheme = sanitizeTheme(theme);
        try {
          await setDoc(doc(db, 'userState', 'prefs'), {
            theme: cleanTheme,
            migratedLegacy: true,
            updatedAt: serverTimestamp(),
          });
          return true;
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, path);
          return false;
        }
      },

      cleanup: cleanupListeners,
    };

    window.CourseMasterDB = api;
    window.dispatchEvent(new CustomEvent('coursemaster:db-ready', { detail: api }));
  } catch (error) {
    console.warn('Firestore initialization failed; using local fallback.', error);
    window.CourseMasterDB = null;
  }
})();
