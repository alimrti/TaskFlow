# TaskFlow – Secure Task Management API

A REST API for managing users and tasks, built with Node.js, Express.js, and MongoDB.

## Technologies
- Node.js and Express.js 5
- MongoDB and Mongoose
- JWT authentication
- bcryptjs password hashing
- Helmet security headers
- express-rate-limit
- Node.js Test Runner
- Docker and GitHub Actions

## Security features
- JWT bearer-token authentication (1-hour expiry)
- Passwords are hashed with bcrypt (12 salt rounds); plaintext passwords are never stored or returned
- Role-based access control: Member, Manager, Admin
- Public registration always assigns the Member role; clients cannot self-promote
- Members can access only their own tasks; Managers and Admins can manage all tasks
- User administration endpoints are Admin-only
- Authentication endpoints are rate-limited
- Helmet security headers, disabled Express fingerprint header, and 10 KB JSON body limit
- Strict allow-list for task updates prevents mass assignment of owner or role fields
- Generic authentication errors and centralized error handling avoid leaking internal details

## Security risks reviewed and mitigations
| Risk | Mitigation |
|---|---|
| Unauthorized access to private tasks | JWT authentication and owner-scoped database queries |
| Privilege escalation / broken access control | Server-controlled roles and role middleware |
| Password disclosure after database compromise | bcrypt password hashing |
| Brute-force login or registration abuse | Rate limiting on authentication endpoints |
| Mass assignment, oversized input, and information leakage | Explicit input allow-lists, size limits, Helmet, and safe error responses |

## Roles
| Role | Permissions |
|---|---|
| Member | Create, view, update, and delete their own tasks |
| Manager | Manage all tasks |
| Admin | Manage all tasks and administer users/roles |

## Setup
Install dependencies:

```bash
npm install
```

Set environment variables before starting the API:

```bash
# Required in production; use a long, random secret
JWT_SECRET=replace-with-a-long-random-secret
MONGO_URL=mongodb://localhost:27017/taskdb
PORT=3000
```

Start the server:

```bash
npm start
```

The API listens on port 3000 by default.

## Authentication
Register a normal account (new accounts always receive the Member role):

```http
POST /api/auth/register
Content-Type: application/json

{"name":"Example User","email":"user@example.com","password":"a-long-password"}
```

Login:

```http
POST /api/auth/login
Content-Type: application/json

{"email":"user@example.com","password":"a-long-password"}
```

Send the returned token on protected requests:

```http
Authorization: Bearer <token>
```

Current account: `GET /api/auth/me`.

### Creating the first administrator
Registration intentionally cannot create an Admin. After registering the first account, promote it directly in the trusted MongoDB administration environment:

```javascript
db.users.updateOne(
  { email: "admin@example.com" },
  { $set: { role: "Admin" } }
)
```

Only an existing Admin can create accounts with elevated roles through `POST /api/users`.

## API endpoints

### Authentication
| Method | Endpoint | Access |
|---|---|---|
| POST | /api/auth/register | Public (Member only) |
| POST | /api/auth/login | Public |
| GET | /api/auth/me | Authenticated |

### Users
| Method | Endpoint | Access |
|---|---|---|
| GET | /api/users | Admin |
| POST | /api/users | Admin |
| GET | /api/users/:id | Admin |
| DELETE | /api/users/:id | Admin |

### Tasks
| Method | Endpoint | Access |
|---|---|---|
| GET | /api/tasks | Authenticated; role-scoped |
| POST | /api/tasks | Authenticated |
| GET | /api/tasks/:id | Owner, Manager, or Admin |
| PUT | /api/tasks/:id | Owner, Manager, or Admin |
| DELETE | /api/tasks/:id | Owner, Manager, or Admin |

## Automated testing
Run tests with:

```bash
npm test
```

Tests use a separate MongoDB database named `taskdb_test`. MongoDB must be running and reachable through `MONGO_URL`.

## Important migration note
This security update adds `passwordHash`, `role`, and task `owner` fields. Existing user documents do not have login credentials; existing tasks do not have owners. Back up the database and migrate/assign task owners before relying on the new owner-based access rules. Existing tasks without an owner will not appear in Member task listings.

## Docker
Build and run:

```bash
docker compose up --build -d
```

Configure `JWT_SECRET` and `MONGO_URL` in the deployment environment. Do not commit real secrets to the repository.

## Project structure
```text
TaskFlow/
├── src/server.js
├── tests/task.test.js
├── docs/ci-cd-flow.md
├── .github/workflows/ci.yml
├── Dockerfile
├── docker-compose.yml
├── package.json
└── README.md
```

**Author:** [alimrti](https://github.com/alimrti)

**Repository:** [TaskFlow](https://github.com/alimrti/TaskFlow)
