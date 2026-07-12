export type UserRole = 'facility' | 'courier' | 'admin';

export interface AppUser {
  id: string;
  email: string;
  role: UserRole;
  fullName: string;
  organizationName?: string;
  phone?: string;
  createdAt: string;
}

export interface FacilityProfile {
  id: string;
  userId: string;
  organizationName: string;
  address: string;
  contactName: string;
  contactPhone: string;
  approved: boolean;
}

export interface CourierProfile {
  id: string;
  userId: string;
  fullName: string;
  phone: string;
  vehicleDescription?: string;
  active: boolean;
  credentialed: boolean;
}
