# JusticeConnect v2 — Production Case Management Platform

## Overview

A complete end-to-end web application for case lifecycle management with:
- JWT authentication and role-based access control
- Real transaction-integrated operations (no demo-only code)
- Trigger-driven automation reflected in real UI state
- Modular backend: routes → controllers → services → DB
- Production-grade frontend SPA

---

## Folder Structure

```
justiceconnect-v2/
├── server.js                         # Express entry point
├── migrate.sql                       # DB schema additions (run once)
├── package.json
├── backend/
│   ├── db/
│   │   └── pool.js                   # MySQL connection pool (promise-based)
│   ├── middleware/
│   │   └── auth.js                   # JWT sign / verify / authorize
│   ├── controllers/
│   │   ├── authController.js         # register, login, me
│   │   ├── caseController.js         # full case lifecycle
│   │   ├── analyticsController.js    # dashboards, audit, stats
│   │   └── evidenceController.js     # multer upload, download
│   └── routes/
│       └── index.js                  # all API routes
├── public/
│   └── index.html                    # SPA frontend
└── uploads/                          # Evidence files (auto-created)
```

---

## Setup

### 1. Database

```bash
mysql -u root -p JusticeConnect < migrate.sql
```

This adds: Users, Case_Log, Evidence, Consultation, Notification tables  
and re-creates all triggers (trust score, auto-close, log-on-change).

Update DB credentials in `backend/db/pool.js` or set env vars:
```
DB_HOST=localhost
DB_USER=root
DB_PASS=your_password
DB_NAME=JusticeConnect
```

### 2. Install dependencies

```bash
cd justiceconnect-v2
npm install
```

### 3. Run

```bash
node server.js
# or: npm start
```

Open: http://localhost:3000

---

## Roles & Workflows

### Survivor
- Register → file a case (atomic transaction: case + Files + log)
- Upload evidence per case
- Track case timeline and trust score
- Anonymous filing supported

### Police Officer
- Login → view only assigned cases
- Update case status (enforced transitions: Pending → Investigating → Resolved)
- Flag cases as spam → DB trigger fires, trust score deducted
- Add investigation notes (logged in Case_Log)

### Lawyer
- View all cases
- Add legal consultation remarks (logged atomically)
- Analytics view

### NGO Admin
- Full visibility: all cases, survivors, officers
- Assign officers to unassigned cases (atomic transaction)
- Escalate stalled cases
- Audit report: unassigned, stalled, high-risk, officer workload
- Transaction monitor panel

---

## API Endpoints

### Auth
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /api/auth/register | No | Register new user |
| POST | /api/auth/login | No | Login, returns JWT |
| GET | /api/auth/me | Yes | Current user info |

### Cases
| Method | Path | Role | Description |
|--------|------|------|-------------|
| GET | /api/cases | All | Role-filtered case list |
| GET | /api/cases/:id | All | Case detail + logs + evidence |
| POST | /api/cases/file | survivor | File new case (transaction) |
| POST | /api/cases/assign | ngo, police | Assign officer (transaction) |
| POST | /api/cases/update | police | Update status (validates transitions) |
| POST | /api/cases/flag | police | Flag spam (trigger fires in transaction) |
| POST | /api/cases/consult | lawyer | Add consultation |
| POST | /api/cases/escalate | ngo | Escalate case |

### Evidence
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /api/evidence/upload | survivor, police | Upload file |
| GET | /api/evidence/:caseID | All (filtered) | List evidence |
| GET | /api/evidence/download/:id | All | Download file |

### Analytics
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /api/analytics/dashboard | All | Role-aware dashboard stats |
| GET | /api/analytics/officers | All | Officer list with load |
| GET | /api/analytics/survivors | ngo, lawyer | Survivor trust scores |
| GET | /api/analytics/audit | ngo | Full audit report |

### Notifications
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /api/notifications | All | User notifications |
| PATCH | /api/notifications/:id/read | All | Mark as read |

---

## Transaction Integration

All transactions power real features — not demos:

| Transaction | Trigger | Where Used |
|-------------|---------|------------|
| Case filing | trg_prevent_low_trust_filing | POST /cases/file |
| Officer assignment | Status update + log | POST /cases/assign |
| Flag spam | trg_flag_spam_reduce_trust | POST /cases/flag |
| Status update | trg_auto_close_resolved_case | POST /cases/update |

The **Transaction Monitor** page (police/ngo sidebar) also exposes:
- T1: Assign (COMMIT)
- T2: Flag + trigger (COMMIT)  
- T3: Rollback demo
- T4: Concurrency — without lock vs. FOR UPDATE

---

## Triggers Used in Real Flows

| Trigger | Fires On | Effect |
|---------|----------|--------|
| trg_flag_spam_reduce_trust | INSERT Flags_Spam | Deducts 20 from survivor TrustScore |
| trg_auto_close_resolved_case | UPDATE Case | Sets Progress_Pct=100 on Resolved |
| trg_prevent_low_trust_filing | INSERT Files | Blocks filing if TrustScore=0 |
| trg_log_status_change | UPDATE Case | Auto-logs every status change |
