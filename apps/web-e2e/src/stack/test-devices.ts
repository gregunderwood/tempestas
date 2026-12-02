interface DeviceSummary {
  id: string;
  name: string;
}

export function removeDevicesNamedFrom(prefix: string): void {
  cy.request<DeviceSummary[]>('/api/devices').then(({ body: devices }) => {
    devices
      .filter((device) => device.name.startsWith(prefix))
      .forEach((device) => {
        cy.request({
          method: 'POST',
          url: `/api/devices/${device.id}/off`,
          failOnStatusCode: false,
        });
        cy.request('DELETE', `/api/devices/${device.id}`);
      });
  });
}
