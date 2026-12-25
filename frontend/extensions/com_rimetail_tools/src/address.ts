import { axiosInstance } from '@/api/axios.ts';

export interface Address {
  domain: string;
  name: string | null;
}

export const addressUrl = (uuid: string): string => `/api/client/servers/${uuid}/rimetail-subdomain`;

export const addressKey = (uuid: string): string[] => ['rimetail', 'address', uuid];

export const fetchAddress = async (uuid: string): Promise<Address> =>
  (await axiosInstance.get<Address>(addressUrl(uuid))).data;
