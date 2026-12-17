import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
  MinLength,
} from 'class-validator';

export class RegisterDto {
  @ApiProperty({
    description: 'Account email; doubles as the login name and verification target.',
    example: 'thao.vovan@example.com',
  })
  @IsEmail()
  email!: string;

  @ApiProperty({
    description:
      'Account password. Policy: at least 8 characters with letters and digits, and it must not contain the email.',
    example: 'VoSinh2026!x',
  })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;

  @ApiProperty({
    description:
      'Self-service roles only. Staff roles (INSTRUCTOR, ADMIN) are created by an admin through the backoffice.',
    enum: ['STUDENT', 'PARENT'],
    example: 'STUDENT',
  })
  @IsIn(['STUDENT', 'PARENT'])
  role!: 'STUDENT' | 'PARENT';

  @ApiProperty({
    description: 'Full display name of the account holder.',
    example: 'Võ Văn Thảo',
  })
  @IsString()
  @Length(2, 100)
  fullName!: string;

  @ApiProperty({
    description:
      'Date of birth (ISO 8601 date). Minors are registered by the club, never self-serve.',
    example: '2008-05-14',
  })
  @IsDateString()
  dateOfBirth!: string;

  @ApiPropertyOptional({ description: 'Contact phone number.', example: '+84901234567' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  phone?: string;
}

export class LoginDto {
  @ApiPropertyOptional({
    description:
      'Email or Vietnamese phone number (+84/84 are normalized to 0). Either this or the legacy "email" field is required.',
    example: '0901234567',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  identifier?: string;

  @ApiPropertyOptional({
    description:
      'Legacy login identifier field (email or Vietnamese phone; +84/84 normalized to 0), kept for backward compatibility.',
    example: 'thao.vovan@example.com',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  email?: string;

  @ApiProperty({ description: 'Account password (plaintext over TLS).', example: 'VoSinh2026!x' })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;

  @ApiPropertyOptional({
    description:
      'Account id chosen from a requiresAccountSelection list. The password is re-verified against this account; a session is never issued from the id alone.',
    example: '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  accountId?: string;

  @ApiPropertyOptional({
    description: 'CAPTCHA token from GET /auth/captcha; required from the 3rd failed attempt.',
    example: 'b1946ac92492d2347c6235b4dce1cf66',
  })
  @IsOptional()
  @IsString()
  @Length(10, 64)
  captchaToken?: string;

  @ApiPropertyOptional({
    description: 'The 5 characters shown in the CAPTCHA SVG (case-insensitive).',
    example: 'K7M2P',
  })
  @IsOptional()
  @IsString()
  @Length(1, 10)
  captchaAnswer?: string;
}

export class UpdateProfileDto {
  @ApiPropertyOptional({
    description: 'New full display name (trimmed, 2..150 characters).',
    example: 'Võ Văn Thảo',
  })
  @IsOptional()
  @IsString()
  @Length(2, 150)
  fullName?: string;

  @ApiPropertyOptional({
    description: 'New contact phone; +84/84 are normalized to 0 before storing.',
    example: '0901234567',
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  phone?: string;
}

export class RefreshTokenDto {
  @ApiProperty({
    description: 'The refresh token returned by login / refresh-token. Rotated on every use.',
    example: 'b3JkZXItc2VjcmV0LXJlZnJlc2gtdG9rZW4tdmFsdWU',
  })
  @IsString()
  @Length(20, 200)
  refreshToken!: string;
}

export class VerifyEmailDto {
  @ApiProperty({
    description: 'Email verification token from the verification link (valid 24 hours).',
    example: '8f1c...a9',
  })
  @IsString()
  @Length(10, 500)
  token!: string;
}

export class EmailOnlyDto {
  @ApiProperty({
    description: 'Account email the mail should be sent to.',
    example: 'thao.vovan@example.com',
  })
  @IsEmail()
  email!: string;
}

export class ResetPasswordDto {
  @ApiProperty({
    description: 'Password reset token from the email link (valid 15 minutes).',
    example: '3b7e...c1',
  })
  @IsString()
  @Length(10, 500)
  token!: string;

  @ApiProperty({
    description: 'New password. Policy: at least 8 characters with letters and digits.',
    example: 'VoSinh2026!y',
  })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;
}
