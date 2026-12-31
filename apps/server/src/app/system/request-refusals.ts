import { HttpException } from '@nestjs/common';
import { RequestRefusal, type RequestingApp } from '@tempestas/machine-upgrade';

export const SERVER_APP: RequestingApp = {
  name: 'The server',
  packageName: 'tempestas-server',
};

/** Runs a step that leaves a request, answering its refusal with the refusal's own code and status. */
export function answerRefusal(leaveRequest: () => void): void {
  try {
    leaveRequest();
  } catch (error: unknown) {
    if (error instanceof RequestRefusal) {
      throw new HttpException(
        { code: error.code, message: error.message },
        error.httpStatus,
      );
    }
    throw error;
  }
}
