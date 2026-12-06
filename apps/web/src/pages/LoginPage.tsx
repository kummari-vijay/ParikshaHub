import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext.js';
import { FormField } from '../components/Primitives.js';

const LoginSchema = z
  .object({
    role: z.enum(['CANDIDATE', 'ADMIN', 'SCAN_HUB', 'DEPARTMENT']),
    userId: z.string().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.role === 'CANDIDATE') {
      const check = z.string().uuid('Candidate UUID is required').safeParse(val.userId?.trim());
      if (!check.success) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['userId'],
          message: 'Please enter a valid Candidate UUID',
        });
      }
    }
  });

type LoginForm = z.infer<typeof LoginSchema>;

const ROLE_HOME: Record<LoginForm['role'], string> = {
  CANDIDATE: '/candidate',
  ADMIN: '/admin',
  SCAN_HUB: '/review-queue',
  DEPARTMENT: '/department',
};

export default function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const roleParam = searchParams.get('role') as LoginForm['role'] | null;
  const initialRole: LoginForm['role'] =
    roleParam && roleParam in ROLE_HOME ? roleParam : 'CANDIDATE';

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors },
  } = useForm<LoginForm>({
    resolver: zodResolver(LoginSchema),
    defaultValues: { role: initialRole, userId: '' },
  });

  useEffect(() => {
    if (roleParam && roleParam in ROLE_HOME) {
      setValue('role', roleParam);
    }
  }, [roleParam, setValue]);

  const selectedRole = watch('role');

  const onSubmit = (data: LoginForm) => {
    login(data.role, data.role === 'CANDIDATE' ? data.userId?.trim() : undefined);
    navigate(ROLE_HOME[data.role]);
  };

  return (
    <section className="card" aria-labelledby="login-heading">
      <h2 id="login-heading">Role Sign-In</h2>
      <form onSubmit={handleSubmit(onSubmit)}>
        <FormField id="role-select" label="Role" error={errors.role?.message}>
          <select id="role-select" {...register('role')} style={{ padding: '0.4rem', width: '100%' }}>
            <option value="CANDIDATE">Candidate</option>
            <option value="ADMIN">Board Admin</option>
            <option value="SCAN_HUB">Scanning Hub / Reviewer</option>
            <option value="DEPARTMENT">Department</option>
          </select>
        </FormField>

        {selectedRole === 'CANDIDATE' && (
          <FormField id="user-id-input" label="Candidate UUID (Required)" error={errors.userId?.message}>
            <input
              id="user-id-input"
              type="text"
              placeholder="e.g. 11111111-1111-4111-8111-111111111111"
              {...register('userId')}
              style={{ padding: '0.4rem', width: '100%', boxSizing: 'border-box' }}
            />
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.4rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setValue('userId', '11111111-1111-4111-8111-111111111111')}
              >
                Use Demo Candidate 1 (Rs 500)
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setValue('userId', '22222222-2222-4222-8222-222222222222')}
              >
                Use Demo Candidate 2 (Waiver)
              </button>
            </div>
          </FormField>
        )}

        <button type="submit" className="btn">
          Sign In
        </button>
      </form>
    </section>
  );
}
