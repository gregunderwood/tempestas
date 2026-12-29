import { Column, Entity, PrimaryGeneratedColumn, Unique } from 'typeorm';
import type { BoxKind } from '@tempestas/domain';

@Entity({ name: 'waiting_boxes' })
@Unique('uq_waiting_boxes_name', ['name'])
@Unique('uq_waiting_boxes_code_hash', ['codeHash'])
export class WaitingBoxEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text' })
  kind!: BoxKind;

  /** The owner confirmed that it takes the place of the node of this name. */
  @Column({ type: 'boolean', name: 'replaces_node', default: false })
  replacesNode!: boolean;

  /** Null once the code has been exchanged, so nothing of a used code is kept. */
  @Column({ type: 'text', name: 'code_hash', nullable: true })
  codeHash!: string | null;

  @Column({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', name: 'expires_at' })
  expiresAt!: Date;

  /** Set while an exchange is under way, and for good once it hands over a login. */
  @Column({ type: 'timestamptz', name: 'code_used_at', nullable: true })
  codeUsedAt!: Date | null;

  @Column({ type: 'timestamptz', name: 'login_made_at', nullable: true })
  loginMadeAt!: Date | null;

  /** An exchange failed after the helper took its request, so the broker may hold a login for this box. */
  @Column({ type: 'boolean', name: 'is_login_unsettled', default: false })
  isLoginUnsettled!: boolean;
}

export function mayHaveLogin(box: WaitingBoxEntity): boolean {
  return box.codeUsedAt !== null || box.isLoginUnsettled;
}

/** The node's old box is cut off, and the box replacing it has not said hello. */
export function hasTakenOverNode(box: WaitingBoxEntity): boolean {
  return box.replacesNode && box.loginMadeAt !== null;
}
