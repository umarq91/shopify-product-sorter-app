import type { LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import {
  useLoaderData,
  useNavigation,
  useSearchParams,
  useFetcher,
} from "@remix-run/react";
import {
  Badge,
  Banner,
  BlockStack,
  Button,
  ButtonGroup,
  Card,
  DataTable,
  Divider,
  IndexTable,
  InlineStack,
  Layout,
  Page,
  Pagination,
  SkeletonBodyText,
  Text,
  Thumbnail,
} from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { useState, useCallback, useEffect } from "react";
import { authenticate } from "../shopify.server";

const PRODUCTS_QUERY = `#graphql
  query GetProducts($first: Int!, $after: String) {
    products(first: $first, after: $after) {
      edges {
        cursor
        node {
          id
          title
          featuredImage {
            url
            altText
          }
          variantsCount {
            count
          }
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  const url = new URL(request.url);
  const cursor = url.searchParams.get("cursor") || null;
  const cursorStack: string[] = url.searchParams.get("cursorStack")
    ? url.searchParams.get("cursorStack")!.split(",")
    : [];

  const response = await admin.graphql(PRODUCTS_QUERY, {
    variables: { first: 20, after: cursor },
  });
  const { data } = await response.json();

  return json({
    products: data.products.edges.map((e: any) => e.node),
    pageInfo: data.products.pageInfo,
    cursorStack,
    currentCursor: cursor,
  });
};

type Variant = {
  id: string;
  title: string;
  sku: string | null;
  price: string;
  position: number;
  inventoryQuantity: number | null;
};

type SortCriteria = "position" | "inventory" | "sales";

type DetailData = {
  product: { id: string; title: string };
  variants: Variant[];
  salesMap: Record<string, number>;
  salesLoaded: boolean;
};

function VariantPanel({
  numericProductId,
  onClose,
}: {
  numericProductId: string;
  onClose: () => void;
}) {
  const detailFetcher = useFetcher<DetailData>();
  const sortFetcher = useFetcher<{ success: boolean; errors: any[] }>();

  const [sortCriteria, setSortCriteria] = useState<SortCriteria>("position");
  const [sortedVariants, setSortedVariants] = useState<Variant[]>([]);

  const productPath = `/app/products/${numericProductId}`;
  const data = detailFetcher.data;
  const isLoadingVariants = detailFetcher.state === "loading" || (!data && detailFetcher.state === "idle");

  // Load variant data on mount
  useEffect(() => {
    detailFetcher.load(productPath);
  }, [numericProductId]);

  // Sync sorted list when data arrives
  useEffect(() => {
    if (data?.variants) {
      setSortedVariants(data.variants);
      setSortCriteria("position");
    }
  }, [data]);

  const handleSort = useCallback(
    (criteria: SortCriteria) => {
      if (!data?.variants) return;
      setSortCriteria(criteria);
      const sorted = [...data.variants].sort((a, b) => {
        if (criteria === "inventory") {
          return (b.inventoryQuantity ?? -1) - (a.inventoryQuantity ?? -1);
        }
        if (criteria === "sales") {
          return (data.salesMap[b.id] || 0) - (data.salesMap[a.id] || 0);
        }
        return a.position - b.position;
      });
      setSortedVariants(sorted);
    },
    [data],
  );

  const handleLoadSales = () => {
    detailFetcher.load(`${productPath}?includeSales=true`);
  };

  const handleApplySort = () => {
    sortFetcher.submit(
      { sortedVariantIds: JSON.stringify(sortedVariants.map((v) => v.id)) },
      { method: "POST", action: productPath },
    );
  };

  const isApplying = sortFetcher.state !== "idle";
  const isLoadingSales = detailFetcher.state === "loading" && !!data;
  const applySuccess = sortFetcher.data?.success === true;
  const applyErrors = sortFetcher.data?.errors ?? [];

  const rows = sortedVariants.map((variant, index) => [
    index + 1,
    variant.title,
    variant.sku || "—",
    variant.inventoryQuantity !== null && variant.inventoryQuantity !== undefined
      ? variant.inventoryQuantity
      : "Not tracked",
    data?.salesLoaded ? (data.salesMap[variant.id] || 0) : "—",
    `$${variant.price}`,
  ]);

  return (
    <Card>
      <BlockStack gap="400">
        <InlineStack align="space-between" blockAlign="center">
          <Text as="h3" variant="headingMd">
            {data?.product.title
              ? `Variants — ${data.product.title}`
              : "Loading variants..."}
          </Text>
          <Button variant="plain" onClick={onClose}>
            Close ✕
          </Button>
        </InlineStack>

        <Divider />

        {isLoadingVariants && !data ? (
          <SkeletonBodyText lines={5} />
        ) : (
          <BlockStack gap="400">
            {applySuccess && (
              <Banner tone="success" title="Variants reordered in Shopify!" onDismiss={() => {}} />
            )}
            {applyErrors.length > 0 && (
              <Banner tone="critical" title="Failed to reorder">
                {applyErrors.map((e: any) => (
                  <p key={e.field}>{e.message}</p>
                ))}
              </Banner>
            )}

            <InlineStack align="space-between" blockAlign="center">
              <Text as="p" variant="bodySm" tone="subdued">
                {sortedVariants.length} variants — sorted{" "}
                {sortCriteria === "position"
                  ? "by original order"
                  : sortCriteria === "inventory"
                    ? "by inventory (highest first)"
                    : "by total sales (highest first)"}
              </Text>
              <ButtonGroup variant="segmented">
                <Button
                  pressed={sortCriteria === "position"}
                  onClick={() => handleSort("position")}
                >
                  Original
                </Button>
                <Button
                  pressed={sortCriteria === "inventory"}
                  onClick={() => handleSort("inventory")}
                >
                  By Inventory ↓
                </Button>
                {data?.salesLoaded ? (
                  <Button
                    pressed={sortCriteria === "sales"}
                    onClick={() => handleSort("sales")}
                    loading={isLoadingSales}
                  >
                    By Sales ↓
                  </Button>
                ) : (
                  <Button
                    onClick={handleLoadSales}
                    loading={isLoadingSales}
                  >
                    Load Sales Data
                  </Button>
                )}
              </ButtonGroup>
            </InlineStack>

            <DataTable
              columnContentTypes={[
                "numeric",
                "text",
                "text",
                "numeric",
                "numeric",
                "numeric",
              ]}
              headings={[
                "New Position",
                "Variant",
                "SKU",
                "Inventory",
                "Total Sold",
                "Price",
              ]}
              rows={rows}
              footerContent={
                data?.salesLoaded
                  ? undefined
                  : 'Click "Load Sales Data" to see total sold per variant'
              }
            />

            <InlineStack align="end">
              <Button
                variant="primary"
                loading={isApplying}
                disabled={sortCriteria === "position"}
                onClick={handleApplySort}
              >
                Apply Sort in Shopify
              </Button>
            </InlineStack>
          </BlockStack>
        )}
      </BlockStack>
    </Card>
  );
}

type Product = {
  id: string;
  title: string;
  featuredImage?: { url: string; altText?: string };
  variantsCount: { count: number };
};

export default function ProductsPage() {
  const { products, pageInfo, cursorStack, currentCursor } =
    useLoaderData<typeof loader>();
  const [, setSearchParams] = useSearchParams();
  const navigation = useNavigation();
  const isLoading = navigation.state === "loading";

  const [expandedProductId, setExpandedProductId] = useState<string | null>(null);

  const handleToggle = (product: Product) => {
    const numericId = product.id.replace("gid://shopify/Product/", "");
    setExpandedProductId((prev) => (prev === numericId ? null : numericId));
  };

  const handleNext = () => {
    const newStack = currentCursor
      ? [...cursorStack, currentCursor]
      : cursorStack;
    setSearchParams({
      cursor: pageInfo.endCursor,
      cursorStack: newStack.join(","),
    });
  };

  const handlePrevious = () => {
    const newStack = [...cursorStack];
    const prevCursor = newStack.pop();
    const params: Record<string, string> = {};
    if (prevCursor) params.cursor = prevCursor;
    if (newStack.length > 0) params.cursorStack = newStack.join(",");
    setSearchParams(params);
  };

  const rows = products.map((product: Product, index: number) => {
    const numericId = product.id.replace("gid://shopify/Product/", "");
    const isExpanded = expandedProductId === numericId;

    return (
      <IndexTable.Row
        id={product.id}
        key={product.id}
        position={index}
        selected={isExpanded}
      >
        <IndexTable.Cell>
          <InlineStack gap="300" blockAlign="center">
            <Thumbnail
              source={product.featuredImage?.url || ""}
              alt={product.featuredImage?.altText || product.title}
              size="small"
            />
            <Text variant="bodyMd" fontWeight="bold" as="span">
              {product.title}
            </Text>
          </InlineStack>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Badge>{`${product.variantsCount.count} variants`}</Badge>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Button
            variant={isExpanded ? "secondary" : "primary"}
            size="slim"
            onClick={() => handleToggle(product)}
          >
            {isExpanded ? "Close ✕" : "Sort Variants"}
          </Button>
        </IndexTable.Cell>
      </IndexTable.Row>
    );
  });

  return (
    <Page>
      <TitleBar title="Variant Sorter" />
      <Layout>
        <Layout.Section>
          <BlockStack gap="400">
            <Card padding="0">
              <IndexTable
                resourceName={{ singular: "product", plural: "products" }}
                itemCount={products.length}
                headings={[
                  { title: "Product" },
                  { title: "Variants" },
                  { title: "Action" },
                ]}
                selectable={false}
                loading={isLoading}
              >
                {rows}
              </IndexTable>
            </Card>

            {expandedProductId && (
              <VariantPanel
                key={expandedProductId}
                numericProductId={expandedProductId}
                onClose={() => setExpandedProductId(null)}
              />
            )}

            <div style={{ display: "flex", justifyContent: "center" }}>
              <Pagination
                hasPrevious={cursorStack.length > 0}
                onPrevious={handlePrevious}
                hasNext={pageInfo.hasNextPage}
                onNext={handleNext}
              />
            </div>
          </BlockStack>
        </Layout.Section>
      </Layout>
    </Page>
  );
}
