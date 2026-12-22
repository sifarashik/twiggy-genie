import jwt from "jsonwebtoken";
import { Request, Response, NextFunction } from "express";

const SECRET = process.env.JWT_SECRET || "dev-secret";

export function signToken(userId: number) {
  return jwt.sign({ uid: userId }, SECRET, { expiresIn: "30d" });
}

export function verifyToken(token: string): number | null {
  try {
    const p = jwt.verify(token, SECRET) as { uid: number };
    return p.uid;
  } catch {
    return null;
  }
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const h = req.headers.authorization || "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : "";
  const uid = verifyToken(token);
  if (!uid) return res.status(401).json({ error: "unauthorized" });
  (req as any).userId = uid;
  next();
}