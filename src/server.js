const express = require("express");
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");

const app = express();
const JWT_SECRET = process.env.JWT_SECRET;
if (process.env.NODE_ENV === "production" && !JWT_SECRET) {
  throw new Error("JWT_SECRET must be configured in production");
}
const tokenSecret = JWT_SECRET || "development-only-change-this-secret";

app.disable("x-powered-by");
app.use(helmet());
app.use(express.json({ limit: "10kb" }));

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { message: "Too many authentication attempts. Try again later." }
});

// Models
const User = mongoose.models.User || mongoose.model("User", new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true, select: false },
  role: { type: String, enum: ["Member", "Manager", "Admin"], default: "Member" }
}, { timestamps: true }));

const Task = mongoose.models.Task || mongoose.model("Task", new mongoose.Schema({
  title: { type: String, required: true, trim: true, maxlength: 160 },
  description: { type: String, trim: true, maxlength: 2000, default: "" },
  completed: { type: Boolean, default: false },
  owner: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true }
}, { timestamps: true }));

const publicUser = user => ({
  id: user._id,
  name: user.name,
  email: user.email,
  role: user.role
});

function signToken(user) {
  return jwt.sign({ sub: user._id.toString() }, tokenSecret, { expiresIn: "1h", issuer: "taskflow" });
}

async function authenticate(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const [scheme, token] = header.split(" ");
    if (scheme !== "Bearer" || !token) {
      return res.status(401).json({ message: "Authentication required" });
    }
    const payload = jwt.verify(token, tokenSecret, { issuer: "taskflow" });
    const user = await User.findById(payload.sub);
    if (!user) return res.status(401).json({ message: "Invalid authentication" });
    req.user = user;
    next();
  } catch {
    return res.status(401).json({ message: "Invalid or expired token" });
  }
}

const allowRoles = (...roles) => (req, res, next) => {
  if (!roles.includes(req.user.role)) return res.status(403).json({ message: "Forbidden" });
  next();
};

const validId = (req, res, next) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return res.status(400).json({ message: "Invalid ID" });
  }
  next();
};

const taskScope = user => user.role === "Admin" || user.role === "Manager"
  ? {} : { owner: user._id };

app.get("/", (req, res) => res.status(200).json({ message: "TaskFlow API is Running" }));

// Public registration always creates a Member; role escalation is not accepted.
app.post("/api/auth/register", authLimiter, async (req, res) => {
  const { name, email, password } = req.body || {};
  if (typeof name !== "string" || !name.trim() ||
      typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      typeof password !== "string" || password.length < 10 || password.length > 128) {
    return res.status(400).json({ message: "Valid name, email and password (10-128 characters) are required" });
  }
  const normalizedEmail = email.trim().toLowerCase();
  if (await User.exists({ email: normalizedEmail })) {
    return res.status(409).json({ message: "Email already registered" });
  }
  const user = await User.create({
    name: name.trim(), email: normalizedEmail,
    passwordHash: await bcrypt.hash(password, 12), role: "Member"
  });
  return res.status(201).json({ user: publicUser(user), token: signToken(user) });
});

app.post("/api/auth/login", authLimiter, async (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== "string" || typeof password !== "string") {
    return res.status(400).json({ message: "Email and password are required" });
  }
  const user = await User.findOne({ email: email.trim().toLowerCase() }).select("+passwordHash");
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    return res.status(401).json({ message: "Invalid email or password" });
  }
  return res.status(200).json({ user: publicUser(user), token: signToken(user) });
});

app.get("/api/auth/me", authenticate, (req, res) => res.json({ user: publicUser(req.user) }));

// User administration is restricted to Admin.
app.get("/api/users", authenticate, allowRoles("Admin"), async (req, res) => {
  const users = await User.find().select("name email role createdAt");
  res.json(users);
});
app.post("/api/users", authenticate, allowRoles("Admin"), async (req, res) => {
  const { name, email, password, role = "Member" } = req.body || {};
  if (typeof name !== "string" || !name.trim() ||
      typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      typeof password !== "string" || password.length < 10 || password.length > 128 ||
      !["Member", "Manager", "Admin"].includes(role)) {
    return res.status(400).json({ message: "Valid name, email, password and role are required" });
  }
  const user = await User.create({
    name: name.trim(), email: email.trim().toLowerCase(),
    passwordHash: await bcrypt.hash(password, 12), role
  });
  res.status(201).json(publicUser(user));
});
app.get("/api/users/:id", authenticate, allowRoles("Admin"), validId, async (req, res) => {
  const user = await User.findById(req.params.id).select("name email role createdAt");
  if (!user) return res.status(404).json({ message: "User not found" });
  res.json(user);
});
app.delete("/api/users/:id", authenticate, allowRoles("Admin"), validId, async (req, res) => {
  if (req.params.id === req.user._id.toString()) {
    return res.status(400).json({ message: "You cannot delete your own account" });
  }
  const user = await User.findByIdAndDelete(req.params.id);
  if (!user) return res.status(404).json({ message: "User not found" });
  await Task.deleteMany({ owner: user._id });
  res.json({ message: "User and their tasks deleted" });
});

// Members can access only their own tasks. Managers and Admins can manage all tasks.
app.get("/api/tasks", authenticate, async (req, res) => {
  const tasks = await Task.find(taskScope(req.user)).sort({ createdAt: -1 });
  res.json(tasks);
});
app.post("/api/tasks", authenticate, async (req, res) => {
  const { title, description = "" } = req.body || {};
  if (typeof title !== "string" || !title.trim() ||
      typeof description !== "string" || description.length > 2000) {
    return res.status(400).json({ message: "A valid title and description are required" });
  }
  const task = await Task.create({ title: title.trim(), description, owner: req.user._id });
  res.status(201).json(task);
});
app.get("/api/tasks/:id", authenticate, validId, async (req, res) => {
  const task = await Task.findOne({ _id: req.params.id, ...taskScope(req.user) });
  if (!task) return res.status(404).json({ message: "Task not found" });
  res.json(task);
});
app.put("/api/tasks/:id", authenticate, validId, async (req, res) => {
  const updates = {};
  if (Object.hasOwn(req.body || {}, "title")) {
    if (typeof req.body.title !== "string" || !req.body.title.trim()) {
      return res.status(400).json({ message: "Title must be a non-empty string" });
    }
    updates.title = req.body.title.trim();
  }
  if (Object.hasOwn(req.body || {}, "description")) {
    if (typeof req.body.description !== "string" || req.body.description.length > 2000) {
      return res.status(400).json({ message: "Invalid description" });
    }
    updates.description = req.body.description;
  }
  if (Object.hasOwn(req.body || {}, "completed")) {
    if (typeof req.body.completed !== "boolean") {
      return res.status(400).json({ message: "Completed must be a boolean" });
    }
    updates.completed = req.body.completed;
  }
  if (!Object.keys(updates).length) return res.status(400).json({ message: "No valid fields to update" });
  const task = await Task.findOneAndUpdate(
    { _id: req.params.id, ...taskScope(req.user) }, { $set: updates },
    { new: true, runValidators: true }
  );
  if (!task) return res.status(404).json({ message: "Task not found" });
  res.json(task);
});
app.delete("/api/tasks/:id", authenticate, validId, async (req, res) => {
  const task = await Task.findOneAndDelete({ _id: req.params.id, ...taskScope(req.user) });
  if (!task) return res.status(404).json({ message: "Task not found" });
  res.json({ message: "Task deleted" });
});

// Centralized safe error responses (do not expose stack traces or database details).
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
    return res.status(400).json({ message: "Invalid JSON format" });
  }
  if (err.name === "ValidationError") return res.status(400).json({ message: "Validation error" });
  if (err.code === 11000) return res.status(409).json({ message: "A record with this value already exists" });
  console.error(err);
  res.status(500).json({ message: "Internal Server Error" });
});

module.exports = { app, User, Task };
async function startServer() {
  await mongoose.connect(process.env.MONGO_URL || "mongodb://localhost:27017/taskdb");
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => console.log(`TaskFlow running on port ${PORT}`));
}
if (require.main === module) {
  startServer().catch(err => { console.error("Server startup failed:", err); process.exit(1); });
}
