import type { Request } from 'express';
import type { PersonEntity } from '../people/models';

export interface SignedIn {
  person: PersonEntity;
  sessionId: string;
}

export interface SignedInRequest extends Request {
  signedIn?: SignedIn;
}
