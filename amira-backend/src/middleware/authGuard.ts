import { NextFunction, Request, Response } from 'express';
import * as admin from 'firebase-admin';
import { resolveSosIdByShareToken, getIncidentState } from '../agents/incidentState';

export interface AuthedRequest extends Request {
  uid?: string;
  userPhone?: string;
  shareTokenSosId?: string;
}

let serviceAccountConfigured = false;

export function setFirebaseServiceAccountConfigured(enabled: boolean): void {
  serviceAccountConfigured = enabled;
}

export function isFirebaseTokenVerifierConfigured(): boolean {
  return admin.apps.length > 0;
}

export function isFirebaseAdminConfigured(): boolean {
  return admin.apps.length > 0 && serviceAccountConfigured;
}

/**
 * Verifies a Firebase Auth Bearer JWT for mobile app requests.
 * If Firebase Admin is unconfigured AND ALLOW_DEV_AUTH_BYPASS=true (local sandbox only),
 * falls back to a deterministic dev uid.
 */
export async function requireFirebaseAuth(
  req: AuthedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    if (!isFirebaseTokenVerifierConfigured() && process.env.ALLOW_DEV_AUTH_BYPASS === 'true') {
      req.uid = req.header('X-Dev-Uid') ?? 'dev_user_01';
      next();
      return;
    }
    res.status(401).json({ error: 'Missing Bearer token' });
    return;
  }

  if (!isFirebaseTokenVerifierConfigured()) {
    if (process.env.ALLOW_DEV_AUTH_BYPASS === 'true') {
      req.uid = req.header('X-Dev-Uid') ?? 'dev_user_01';
      next();
      return;
    }
    res.status(503).json({ error: 'Firebase Admin not configured on server' });
    return;
  }

  try {
    const decoded = await admin.auth().verifyIdToken(header.slice(7));
    req.uid = decoded.uid;
    req.userPhone =
      typeof decoded.phone_number === 'string' ? decoded.phone_number : undefined;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired Firebase token' });
  }
}

/**
 * Allows access to an SOS incident's trace or evidence ONLY if:
 *  1. Valid shareToken (?token=...) bound to this sosId, OR
 *  2. Authenticated Firebase owner (uid === incident.uid), OR
 *  3. Authenticated registered guardian for incident.uid.
 */
export async function requireIncidentAccess(
  req: AuthedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const sosId = typeof req.params.sosId === 'string' ? req.params.sosId : req.params.sosId?.[0];
  if (!sosId) {
    res.status(400).json({ error: 'Missing sosId parameter' });
    return;
  }

  const shareToken =
    typeof req.query.token === 'string' ? req.query.token : undefined;
  if (shareToken) {
    const mappedSosId = await resolveSosIdByShareToken(shareToken);
    if (mappedSosId && mappedSosId === sosId) {
      req.shareTokenSosId = mappedSosId;
      next();
      return;
    }
  }

  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized: valid token or share link required' });
    return;
  }

  if (!isFirebaseAdminConfigured()) {
    res.status(401).json({ error: 'Invalid share token' });
    return;
  }

  try {
    const decoded = await admin.auth().verifyIdToken(header.slice(7));
    const state = await getIncidentState(sosId);
    let incidentUid = state?.uid;

    if (!incidentUid) {
      const incidentSnap = await admin
        .firestore()
        .collection('sos_incidents')
        .doc(sosId)
        .get();
      if (!incidentSnap.exists) {
        res.status(404).json({ error: 'Incident not found' });
        return;
      }
      incidentUid = incidentSnap.data()?.uid as string | undefined;
    }

    if (!incidentUid) {
      res.status(403).json({ error: 'Incident ownership invalid' });
      return;
    }

    if (decoded.uid === incidentUid) {
      req.uid = decoded.uid;
      next();
      return;
    }

    const guardiansSnap = await admin
      .firestore()
      .collection('guardians')
      .where('uid', '==', incidentUid)
      .get();

    const callerDigits =
      typeof decoded.phone_number === 'string'
        ? decoded.phone_number.replace(/\D/g, '').slice(-10)
        : null;

    const isGuardian = guardiansSnap.docs.some((doc) => {
      const data = doc.data();
      if (data.guardianUid && data.guardianUid === decoded.uid) return true;
      if (callerDigits && typeof data.phone === 'string') {
        return data.phone.replace(/\D/g, '').slice(-10) === callerDigits;
      }
      return false;
    });

    if (!isGuardian) {
      res.status(403).json({ error: 'Forbidden: not owner or registered guardian' });
      return;
    }

    req.uid = decoded.uid;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid Firebase token' });
  }
}
