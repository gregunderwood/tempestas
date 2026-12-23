import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CalibrationProposalRequestDto } from './calibration-proposal-request.dto';
import { ConfirmCalibrationsRequestDto } from './confirm-calibrations-request.dto';
import { SetCalibrationRequestDto } from './set-calibration-request.dto';

const SENSORS = [
  { nodeId: 'sim-pi', sensorId: 'scd4x-0' },
  { nodeId: 'sim-esp32', sensorId: 'scd4x-1' },
];

const PROPOSAL = {
  metric: 'temperature',
  windowMinutes: 2,
  reference: 'mean',
  sensors: SENSORS,
};

function isValid<Dto extends object>(
  dtoClass: new () => Dto,
  body: unknown,
): boolean {
  return (
    validateSync(plainToInstance(dtoClass, body), {
      whitelist: true,
      forbidNonWhitelisted: true,
    }).length === 0
  );
}

describe('CalibrationProposalRequestDto', () => {
  it('takes a proposal against the mean or a sensor', () => {
    expect(isValid(CalibrationProposalRequestDto, PROPOSAL)).toBe(true);
    expect(
      isValid(CalibrationProposalRequestDto, {
        ...PROPOSAL,
        reference: SENSORS[0],
      }),
    ).toBe(true);
  });

  it.each([0, 31, 1.5])('refuses a window of %s minutes', (windowMinutes) => {
    expect(
      isValid(CalibrationProposalRequestDto, { ...PROPOSAL, windowMinutes }),
    ).toBe(false);
  });

  it('refuses a metric that is not one', () => {
    expect(
      isValid(CalibrationProposalRequestDto, {
        ...PROPOSAL,
        metric: 'pressure',
      }),
    ).toBe(false);
  });

  it('refuses a sensor without its node', () => {
    expect(
      isValid(CalibrationProposalRequestDto, {
        ...PROPOSAL,
        sensors: [{ sensorId: 'scd4x-0' }, SENSORS[1]],
      }),
    ).toBe(false);
  });

  it('refuses a missing reference', () => {
    expect(
      isValid(CalibrationProposalRequestDto, {
        metric: PROPOSAL.metric,
        windowMinutes: PROPOSAL.windowMinutes,
        sensors: PROPOSAL.sensors,
      }),
    ).toBe(false);
  });
});

describe('ConfirmCalibrationsRequestDto', () => {
  it('takes offsets for one metric', () => {
    expect(
      isValid(ConfirmCalibrationsRequestDto, {
        metric: 'co2',
        offsets: [{ ...SENSORS[0], offset: -40 }],
      }),
    ).toBe(true);
  });

  it('refuses an offset that is not a number', () => {
    expect(
      isValid(ConfirmCalibrationsRequestDto, {
        metric: 'co2',
        offsets: [{ ...SENSORS[0], offset: '-40' }],
      }),
    ).toBe(false);
  });
});

describe('SetCalibrationRequestDto', () => {
  it.each([[-0.25], [0]])('takes %s', (offset) => {
    expect(isValid(SetCalibrationRequestDto, { offset })).toBe(true);
  });

  it.each([[null], ['0.1'], [Number.NaN]])('refuses %s', (offset) => {
    expect(isValid(SetCalibrationRequestDto, { offset })).toBe(false);
  });
});
