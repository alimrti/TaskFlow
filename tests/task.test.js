const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { app, Task, User } = require("../src/server");

let server;
let baseURL;
let memberToken;
let otherToken;

async function register(name, email) {
  const response = await fetch(`${baseURL}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, email, password: "strong-password-123" })
  });
  return response.json();
}

before(async () => {
  await mongoose.connect(process.env.MONGO_URL || "mongodb://127.0.0.1:27017/taskdb_test");
  server = app.listen(0);
  await new Promise(resolve => server.once("listening", resolve));
  baseURL = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(async () => {
  await Task.deleteMany({});
  await User.deleteMany({});
  const passwordHash = await bcrypt.hash("strong-password-123", 12);
  const [member, other] = await User.create([
    { name: "Member One", email: "one@example.com", passwordHash, role: "Member" },
    { name: "Member Two", email: "two@example.com", passwordHash, role: "Member" }
  ]);
  const secret = process.env.JWT_SECRET || "development-only-change-this-secret";
  const makeToken = user => jwt.sign(
    { sub: user._id.toString() }, secret, { expiresIn: "1h", issuer: "taskflow" }
  );
  memberToken = makeToken(member);
  otherToken = makeToken(other);
});

after(async () => {
  if (server) await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  await mongoose.disconnect();
});

const auth = token => ({ Authorization: `Bearer ${token}` });
const json = { "Content-Type": "application/json" };

test("TC-01: Home endpoint returns 200", async () => {
  const response = await fetch(baseURL);
  assert.equal(response.status, 200);
});

test("TC-02: Registration creates Member and stores only password hash", async () => {
  const result = await register("Third User", "three@example.com");
  assert.ok(result.token);
  assert.equal(result.user.role, "Member");
  assert.equal(await User.countDocuments({ passwordHash: { $exists: true } }), 3);
  assert.equal(JSON.stringify(result).includes("passwordHash"), false);
});

test("TC-03: Registration cannot assign elevated role", async () => {
  const response = await fetch(`${baseURL}/api/auth/register`, {
    method: "POST", headers: json,
    body: JSON.stringify({ name: "Attacker", email: "attacker@example.com", password: "strong-password-123", role: "Admin" })
  });
  const result = await response.json();
  assert.equal(response.status, 201);
  assert.equal(result.user.role, "Member");
});

test("TC-04: Tasks require authentication", async () => {
  const response = await fetch(`${baseURL}/api/tasks`);
  assert.equal(response.status, 401);
});

test("TC-05: Member can create and retrieve own task", async () => {
  const created = await fetch(`${baseURL}/api/tasks`, {
    method: "POST", headers: { ...json, ...auth(memberToken) },
    body: JSON.stringify({ title: "My private task", description: "Only mine" })
  });
  const task = await created.json();
  assert.equal(created.status, 201);
  assert.ok(task.owner);
  const retrieved = await fetch(`${baseURL}/api/tasks/${task._id}`, { headers: auth(memberToken) });
  assert.equal(retrieved.status, 200);
});

test("TC-06: Member cannot read another member's task", async () => {
  const created = await fetch(`${baseURL}/api/tasks`, {
    method: "POST", headers: { ...json, ...auth(memberToken) },
    body: JSON.stringify({ title: "Private" })
  });
  const task = await created.json();
  const response = await fetch(`${baseURL}/api/tasks/${task._id}`, { headers: auth(otherToken) });
  assert.equal(response.status, 404);
});

test("TC-07: Member cannot access admin user listing", async () => {
  const response = await fetch(`${baseURL}/api/users`, { headers: auth(memberToken) });
  assert.equal(response.status, 403);
});

test("TC-08: Admin can list users", async () => {
  const admin = await User.create({
    name: "Administrator", email: "admin@example.com",
    passwordHash: await bcrypt.hash("admin-password-123", 12), role: "Admin"
  });
  const token = jwt.sign({ sub: admin._id.toString() }, process.env.JWT_SECRET || "development-only-change-this-secret", { expiresIn: "1h", issuer: "taskflow" });
  const response = await fetch(`${baseURL}/api/users`, { headers: auth(token) });
  assert.equal(response.status, 200);
  const users = await response.json();
  assert.equal(users.length, 3);
  assert.equal(JSON.stringify(users).includes("passwordHash"), false);
});

test("TC-09: Reject invalid task ID after authentication", async () => {
  const response = await fetch(`${baseURL}/api/tasks/not-an-id`, { headers: auth(memberToken) });
  assert.equal(response.status, 400);
});
