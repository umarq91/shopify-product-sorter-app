import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import {
  useLoaderData,
  useSearchParams,
  useFetcher,
} from "@remix-run/react";
import {
  Banner,
  BlockStack,
  Button,
  ButtonGroup,
  Card,
  DataTable,
  InlineStack,
  Layout,
  Page,
  Spinner,
  Text,
} from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { useState, useCallback, useEffect } from "react";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";

const CACHE_TTL_MS = 1000 * 60 * 60; // 1 hour

const GET_PRODUCT_VARIANTS_QUERY = `#graphql
  query GetProductVariants($productId: ID!) {
    product(id: $productId) {
      id
      title
      variants(first: 100) {
        edges {
          node {
            id
            title
            sku
            price
            position
            inventoryQuantity
            selectedOptions {
              name
              value
            }
          }
        }
      }
    }
  }
`;

const GET_VARIANT_SALES_QUERY = `#graphql
  query GetVariantSales($after: String) {
    orders(
      first: 250,
      after: $after,
      query: "financial_status:paid OR financial_status:partially_refunded"
    ) {
      edges {
        cursor
        node {
          lineItems(first: 100) {
            edges {
              node {
                variant { id }
                product { id }
                quantity
              }
            }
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

const REORDER_VARIANTS_MUTATION = `#graphql
  mutation ReorderVariants($productId: ID!, $positions: [ProductVariantPositionInput!]!) {
    productVariantsBulkReorder(productId: $productId, positions: $positions) {
      userErrors {
        field
        message
      }
    }
  }
`;

async function fetchVariantSales(
  admin: any,
  productId: string,
): Promise<Record<string, number>> {
  const salesMap: Record<string, number> = {};
  let cursor: string | null = null;
  let hasNextPage = true;

  while (hasNextPage) {
    const response = await admin.graphql(GET_VARIANT_SALES_QUERY, {
      variables: { after: cursor },
    });
    const { data } = await response.json();

    for (const orderEdge of data.orders.edges) {
      for (const lineEdge of orderEdge.node.lineItems.edges) {
        const line = lineEdge.node;
        if (line.product?.id === productId && line.variant?.id) {
          salesMap[line.variant.id] =
            (salesMap[line.variant.id] || 0) + line.quantity;
        }
      }
    }

    hasNextPage = data.orders.pageInfo.hasNextPage;
    cursor = data.orders.pageInfo.endCursor;
  }

  return salesMap;
}

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const productId = `gid://shopify/Product/${params.productId}`;
  const url = new URL(request.url);
  const includeSales = url.searchParams.get("includeSales") === "true";
  const shop = session.shop;

  const variantsResponse = await admin.graphql(GET_PRODUCT_VARIANTS_QUERY, {
    variables: { productId },
  });
  const variantsJson = await variantsResponse.json();
  const product = variantsJson.data.product;

  if (!product) {
    throw new Response("Product not found", { status: 404 });
  }

  const variants = product.variants.edges.map((e: any) => e.node);

  let salesMap: Record<string, number> = {};
  let salesLoaded = false;

  if (includeSales) {
    const cached = await prisma.variantSalesCache.findUnique({
      where: { shop_productId: { shop, productId } },
    });

    const cacheValid =
      cached && Date.now() - cached.cachedAt.getTime() < CACHE_TTL_MS;

    if (cacheValid) {
      salesMap = JSON.parse(cached.salesData);
    } else {
      salesMap = await fetchVariantSales(admin, productId);
      await prisma.variantSalesCache.upsert({
        where: { shop_productId: { shop, productId } },
        create: { shop, productId, salesData: JSON.stringify(salesMap) },
        update: { salesData: JSON.stringify(salesMap), cachedAt: new Date() },
      });
    }
    salesLoaded = true;
  }

  return json({ product, variants, salesMap, salesLoaded });
};

export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  const productId = `gid://shopify/Product/${params.productId}`;
  const formData = await request.formData();
  const sortedIdsJson = formData.get("sortedVariantIds") as string;
  const sortedVariantIds: string[] = JSON.parse(sortedIdsJson);

  const positions = sortedVariantIds.map((id, index) => ({
    id,
    position: index + 1,
  }));

  const response = await admin.graphql(REORDER_VARIANTS_MUTATION, {
    variables: { productId, positions },
  });
  const { data } = await response.json();
  const { userErrors } = data.productVariantsBulkReorder;

  if (userErrors.length > 0) {
    return json({ success: false, errors: userErrors }, { status: 422 });
  }

  return json({ success: true, errors: [] });
};

type SortCriteria = "position" | "inventory" | "sales";

type Variant = {
  id: string;
  title: string;
  sku: string | null;
  price: string;
  position: number;
  inventoryQuantity: number | null;
  selectedOptions: { name: string; value: string }[];
};

export default function ProductVariantSorterPage() {
  const { product, variants, salesMap, salesLoaded } =
    useLoaderData<typeof loader>();
  const [, setSearchParams] = useSearchParams();
  const fetcher = useFetcher<typeof action>();

  const [sortCriteria, setSortCriteria] = useState<SortCriteria>("position");
  const [sortedVariants, setSortedVariants] = useState<Variant[]>(variants);

  // Sync when loader refreshes (e.g. after sales load)
  useEffect(() => {
    setSortedVariants(variants);
    setSortCriteria("position");
  }, [variants]);

  const handleSort = useCallback(
    (criteria: SortCriteria) => {
      setSortCriteria(criteria);
      const sorted = [...variants].sort((a: Variant, b: Variant) => {
        if (criteria === "inventory") {
          return (b.inventoryQuantity ?? -1) - (a.inventoryQuantity ?? -1);
        }
        if (criteria === "sales") {
          return (salesMap[b.id] || 0) - (salesMap[a.id] || 0);
        }
        return a.position - b.position;
      });
      setSortedVariants(sorted);
    },
    [variants, salesMap],
  );

  const handleApplySort = () => {
    fetcher.submit(
      { sortedVariantIds: JSON.stringify(sortedVariants.map((v) => v.id)) },
      { method: "POST" },
    );
  };

  const isApplying = fetcher.state !== "idle";
  const applySuccess = fetcher.data?.success === true;
  const applyErrors = fetcher.data?.errors ?? [];

  const rows = sortedVariants.map((variant: Variant, index: number) => [
    index + 1,
    variant.title,
    variant.sku || "—",
    variant.inventoryQuantity !== null ? variant.inventoryQuantity : "Not tracked",
    salesLoaded ? (salesMap[variant.id] || 0) : "—",
    `$${variant.price}`,
  ]);

  return (
    <Page backAction={{ url: "/app/products" }} title={product.title}>
      <TitleBar title={`Sort Variants — ${product.title}`} />
      <Layout>
        <Layout.Section>
          <BlockStack gap="400">
            {applySuccess && (
              <Banner
                tone="success"
                title="Variants reordered successfully in Shopify"
                onDismiss={() => {}}
              />
            )}
            {applyErrors.length > 0 && (
              <Banner tone="critical" title="Failed to reorder variants">
                {applyErrors.map((e: any) => (
                  <p key={e.field}>{e.message}</p>
                ))}
              </Banner>
            )}

            <Card>
              <BlockStack gap="400">
                <InlineStack align="space-between" blockAlign="center">
                  <Text as="h2" variant="headingMd">
                    {variants.length} Variants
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
                    {salesLoaded ? (
                      <Button
                        pressed={sortCriteria === "sales"}
                        onClick={() => handleSort("sales")}
                      >
                        By Sales ↓
                      </Button>
                    ) : (
                      <Button
                        onClick={() =>
                          setSearchParams({ includeSales: "true" })
                        }
                      >
                        Load Sales Data
                      </Button>
                    )}
                  </ButtonGroup>
                </InlineStack>

                {fetcher.state === "loading" ? (
                  <InlineStack align="center">
                    <Spinner size="small" />
                    <Text as="span" variant="bodyMd">
                      Loading sales data...
                    </Text>
                  </InlineStack>
                ) : null}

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
            </Card>
          </BlockStack>
        </Layout.Section>
      </Layout>
    </Page>
  );
}
