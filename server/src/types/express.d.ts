import type { PublicUser } from "../auth/auth-service.js";

// requireAuth sets req.user for authenticated requests.
declare global {
  namespace Express {
    interface Request {
      user?: PublicUser;
    }
  }
}

export {};
