import { BrandLoader } from '@/components/ui/brand-loader';

export default function Loading() {
  return (
    <div className="flex h-full min-h-[40vh] items-center justify-center">
      <BrandLoader />
    </div>
  );
}
