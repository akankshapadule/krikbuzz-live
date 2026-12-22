import { Router } from 'express';
import { z } from 'zod';
import { authController } from '../controllers/authController.ts';
import { authLimiter } from '../middleware/rateLimiter.ts';
import { validateBody } from '../middleware/validate.ts';

const SignupSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters.').max(120),
  email: z.string().trim().email('Please provide a valid email address.').max(255),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
});

const LoginSchema = z.object({
  email: z.string().trim().email('Please provide a valid email address.').max(255),
  password: z.string().min(1, 'Password is required.').max(128),
});

export const authRoutes = Router();

authRoutes.post('/signup', authLimiter, validateBody(SignupSchema), authController.signup);
authRoutes.post('/login', authLimiter, validateBody(LoginSchema), authController.login);
