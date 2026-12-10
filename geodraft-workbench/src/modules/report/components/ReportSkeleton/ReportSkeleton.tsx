import { Card, Skeleton, SkeletonRegion } from '../../../../shared/ui';

/** The report's shape while it loads, so the page does not jump when the numbers arrive. */
export function ReportSkeleton() {
  return <SkeletonRegion label="Loading the report" className="grid gap-4">
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      {Array.from({ length: 6 }, (_, index) => <Card key={index} className="grid gap-2 p-4">
        <Skeleton className="h-3 w-20" />
        <Skeleton className="h-7 w-16" />
      </Card>)}
    </div>
    <div className="grid gap-4 lg:grid-cols-2">
      {Array.from({ length: 2 }, (_, index) => <Card key={index} className="grid gap-3 p-5">
        <Skeleton className="h-4 w-40" />
        {Array.from({ length: 4 }, (_, row) => <Skeleton key={row} className="h-5 w-full" />)}
      </Card>)}
    </div>
    <Card className="grid gap-3 p-5">
      <Skeleton className="h-4 w-48" />
      {Array.from({ length: 6 }, (_, row) => <Skeleton key={row} className="h-6 w-full" />)}
    </Card>
  </SkeletonRegion>;
}
