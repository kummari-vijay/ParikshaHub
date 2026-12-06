import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext.js';
import { FormField } from '../components/Primitives.js';

const LoginSchema = z.object({
  role: z.enum(['CANDIDATE', 'ADMIN', 'SCAN_HUB', 'DEPARTMENT']),
  userId: z.string().optional(),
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
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<LoginForm>({
    resolver: zodResolver(LoginSchema),
    defaultValues: { role: 'CANDIDATE', userId: '' },
  });

  const onSubmit = (data: LoginForm) => {
    login(data.role, data.userId);
    navigate(ROLE_HOME[data.role]);
  };

  return (
    <section className="card" aria-labelledby="login-heading">
      <h2 id="login-heading">Demo Role Sign-In</h2>
      <form onSubmit={handleSubmit(onSubmit)}>
        <FormField id="role-select" label="Role" error={errors.role?.message}>
          <select id="role-select" {...register('role')} style={{ padding: '0.4rem', width: '100%' }}>
            <option value="CANDIDATE">Candidate</option>
            <option value="ADMIN">Board Admin</option>
            <option value="SCAN_HUB">Scanning Hub / Reviewer</option>
            <option value="DEPARTMENT">Department</option>
          </select>
        </FormField>

        <FormField id="user-id-input" label="Demo ID (optional)" error={errors.userId?.message}>
          <input
            id="user-id-input"
            type="text"
            placeholder="Leave blank for default demo ID"
            {...register('userId')}
            style={{ padding: '0.4rem', width: '100%', boxSizing: 'border-box' }}
          />
        </FormField>

        <button type="submit" className="btn">
          Sign In
        </button>
      </form>
    </section>
  );
}
