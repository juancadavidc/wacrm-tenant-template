import { InstagramConfig } from '@/components/instagram/instagram-config';

// El acceso lo decide el middleware por la sección contratada `instagram`.
export default function InstagramPage() {
  return (
    <div className="p-6">
      <InstagramConfig />
    </div>
  );
}
